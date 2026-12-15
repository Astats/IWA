import {
  type Category,
  categorySchema,
  DomainError,
  type Transaction,
  transactionSchema,
} from '@budget/core';
import { and, asc, count, eq, gt, max, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { categories, transactions } from './schema';

export interface ChangePage {
  readonly categories: Category[];
  readonly transactions: Transaction[];
  /** Highest `server_version` in this page (`since` when the page is empty). */
  readonly cursor: number;
  readonly hasMore: boolean;
}

export interface SyncStatus {
  /** Highest `server_version` of the user's rows (0 for an empty account). */
  readonly head: number;
  /** Row counts, tombstones included. */
  readonly rows: { readonly categories: number; readonly transactions: number };
}

type CategoryRow = typeof categories.$inferSelect;
type TransactionRow = typeof transactions.$inferSelect;

const iso = (d: Date) => d.toISOString();
const isoOrNull = (d: Date | null) => (d === null ? null : d.toISOString());

function toCategory(r: CategoryRow): Category {
  return {
    id: r.id,
    name: r.name,
    kind: r.kind,
    color: r.color,
    icon: r.icon,
    sortOrder: r.sortOrder,
    createdAt: iso(r.createdAt),
    updatedAt: iso(r.updatedAt),
    deletedAt: isoOrNull(r.deletedAt),
  };
}

function toTransaction(r: TransactionRow): Transaction {
  return {
    id: r.id,
    kind: r.kind,
    amountMinor: r.amountMinor,
    currency: r.currency,
    categoryId: r.categoryId,
    date: r.date,
    note: r.note,
    createdAt: iso(r.createdAt),
    updatedAt: iso(r.updatedAt),
    deletedAt: isoOrNull(r.deletedAt),
  };
}

/** The single row an INSERT ... RETURNING produced. */
export function one<T>(row: T | undefined): T {
  if (row === undefined) throw new Error('expected one returned row');
  return row;
}

/** Postgres error codes mapped to the domain errors the sync rules (Step 5.4) handle. */
function mapPgError(err: unknown): unknown {
  const code = pgErrorCode(err);
  if (code === '23503') return new DomainError('CATEGORY_NOT_FOUND', 'category not found');
  if (code === '23505') return new DomainError('DUPLICATE_CATEGORY_NAME', 'duplicate name');
  if (code === '23514') return new DomainError('VALIDATION', 'row violates a check constraint');
  return err;
}

export function pgErrorCode(err: unknown): string | undefined {
  for (let e: unknown = err, depth = 0; e && typeof e === 'object' && depth < 4; depth++) {
    const code = (e as { code?: unknown }).code;
    if (typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code)) return code;
    e = (e as { cause?: unknown }).cause;
  }
  return undefined;
}

/**
 * The synced rows of one user. Only {@link PgDatabase.withUser} creates it, inside a transaction
 * that has `app.user_id` set, so every statement is scoped twice: by the explicit `user_id`
 * condition here and by row-level security (server design §4.3).
 *
 * Writes store the row as given (Zod-validated first) and assign a new `server_version`; an update
 * keeps the stored `created_at`. Last-write-wins and the cross-row rules are Step 5.4.
 */
export class UserScope {
  constructor(
    private readonly db: NodePgDatabase,
    readonly userId: string,
  ) {}

  async writeCategory(input: Category): Promise<number> {
    const row = categorySchema.parse(input);
    const values = {
      userId: this.userId,
      id: row.id,
      name: row.name,
      kind: row.kind,
      color: row.color,
      icon: row.icon,
      sortOrder: row.sortOrder,
      createdAt: new Date(row.createdAt),
      updatedAt: new Date(row.updatedAt),
      deletedAt: row.deletedAt === null ? null : new Date(row.deletedAt),
    };
    try {
      const [res] = await this.db
        .insert(categories)
        .values(values)
        .onConflictDoUpdate({
          target: [categories.userId, categories.id],
          set: {
            name: values.name,
            kind: values.kind,
            color: values.color,
            icon: values.icon,
            sortOrder: values.sortOrder,
            updatedAt: values.updatedAt,
            deletedAt: values.deletedAt,
            serverVersion: sql`nextval('change_seq')`,
          },
        })
        .returning({ version: categories.serverVersion });
      return one(res).version;
    } catch (err) {
      throw mapPgError(err);
    }
  }

  async writeTransaction(input: Transaction): Promise<number> {
    const row = transactionSchema.parse(input);
    const values = {
      userId: this.userId,
      id: row.id,
      kind: row.kind,
      amountMinor: row.amountMinor,
      currency: row.currency,
      categoryId: row.categoryId,
      date: row.date,
      note: row.note,
      createdAt: new Date(row.createdAt),
      updatedAt: new Date(row.updatedAt),
      deletedAt: row.deletedAt === null ? null : new Date(row.deletedAt),
    };
    try {
      const [res] = await this.db
        .insert(transactions)
        .values(values)
        .onConflictDoUpdate({
          target: [transactions.userId, transactions.id],
          set: {
            kind: values.kind,
            amountMinor: values.amountMinor,
            currency: values.currency,
            categoryId: values.categoryId,
            date: values.date,
            note: values.note,
            updatedAt: values.updatedAt,
            deletedAt: values.deletedAt,
            serverVersion: sql`nextval('change_seq')`,
          },
        })
        .returning({ version: transactions.serverVersion });
      return one(res).version;
    } catch (err) {
      throw mapPgError(err);
    }
  }

  async getCategory(id: string): Promise<Category | undefined> {
    const [row] = await this.db
      .select()
      .from(categories)
      .where(and(eq(categories.userId, this.userId), eq(categories.id, id)));
    return row ? toCategory(row) : undefined;
  }

  async getTransaction(id: string): Promise<Transaction | undefined> {
    const [row] = await this.db
      .select()
      .from(transactions)
      .where(and(eq(transactions.userId, this.userId), eq(transactions.id, id)));
    return row ? toTransaction(row) : undefined;
  }

  /** Rows with `server_version > since`, oldest first, tombstones included. */
  async changesSince(since: number, limit: number): Promise<ChangePage> {
    if (!Number.isSafeInteger(since) || since < 0) throw new RangeError('since');
    if (!Number.isSafeInteger(limit) || limit < 1) throw new RangeError('limit');
    const [cats, txs] = await Promise.all([
      this.db
        .select()
        .from(categories)
        .where(and(eq(categories.userId, this.userId), gt(categories.serverVersion, since)))
        .orderBy(asc(categories.serverVersion))
        .limit(limit + 1),
      this.db
        .select()
        .from(transactions)
        .where(and(eq(transactions.userId, this.userId), gt(transactions.serverVersion, since)))
        .orderBy(asc(transactions.serverVersion))
        .limit(limit + 1),
    ]);
    // Versions come from one sequence, so merging both lists gives the global order.
    const merged = [
      ...cats.map((r) => ({ v: r.serverVersion, c: r, t: undefined })),
      ...txs.map((r) => ({ v: r.serverVersion, c: undefined, t: r })),
    ].sort((a, b) => a.v - b.v);
    const page = merged.slice(0, limit);
    return {
      categories: page.flatMap((e) => (e.c ? [toCategory(e.c)] : [])),
      transactions: page.flatMap((e) => (e.t ? [toTransaction(e.t)] : [])),
      cursor: page.at(-1)?.v ?? since,
      hasMore: merged.length > limit,
    };
  }

  async status(): Promise<SyncStatus> {
    const [[c], [t]] = await Promise.all([
      this.db
        .select({ n: count(), head: max(categories.serverVersion) })
        .from(categories)
        .where(eq(categories.userId, this.userId)),
      this.db
        .select({ n: count(), head: max(transactions.serverVersion) })
        .from(transactions)
        .where(eq(transactions.userId, this.userId)),
    ]);
    return {
      head: Math.max(c?.head ?? 0, t?.head ?? 0),
      rows: { categories: c?.n ?? 0, transactions: t?.n ?? 0 },
    };
  }
}
