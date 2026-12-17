import type { CategoryIcon } from '@budget/core';
import { sql } from 'drizzle-orm';
import {
  bigint,
  bigserial,
  check,
  customType,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  pgSequence,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

/*
 * PostgreSQL schema for the sync server (server design §4, BUILD_PLAN Step 5.2). The synced tables
 * mirror the SQLite schema (`../schema.ts`) column for column, plus `user_id` and `server_version`;
 * a parity test keeps them in step. Row-level security, roles and grants are in the hand-written
 * migration `migrations/pg/0001_rls.sql`; `schema_migrations` is owned by the migrator.
 */

const bytea = customType<{ data: Buffer; driverData: Buffer }>({ dataType: () => 'bytea' });

/** `timestamptz(3)`: the client's ISO strings (millisecond precision, UTC) round-trip exactly. */
const ts = (name: string) => timestamp(name, { withTimezone: true, precision: 3, mode: 'date' });

const kindCheck = (column: unknown) => sql`${column} in ('income', 'expense')`;

/** One sequence for both synced tables: a user's versions only ever increase (with gaps). */
export const changeSeq = pgSequence('change_seq', { startWith: 1 });

const serverVersion = () =>
  bigint('server_version', { mode: 'number' })
    .notNull()
    .default(sql`nextval('change_seq')`);

export const users = pgTable(
  'users',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    oidcIssuer: text('oidc_issuer').notNull(),
    oidcSubject: text('oidc_subject').notNull(),
    email: text('email'),
    displayName: text('display_name'),
    createdAt: ts('created_at').notNull().defaultNow(),
    lastLoginAt: ts('last_login_at'),
  },
  (t) => [uniqueIndex('users_identity_uq').on(t.oidcIssuer, t.oidcSubject)],
);

const userId = () =>
  uuid('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' });

export const categories = pgTable(
  'categories',
  {
    userId: userId(),
    id: uuid('id').notNull(),
    name: text('name').notNull(),
    kind: text('kind', { enum: ['income', 'expense'] }).notNull(),
    color: text('color').notNull(),
    // Only written after validation against the core icon allow-list.
    icon: text('icon').$type<CategoryIcon>().notNull(),
    sortOrder: integer('sort_order').notNull().default(0),
    createdAt: ts('created_at').notNull(),
    updatedAt: ts('updated_at').notNull(),
    deletedAt: ts('deleted_at'),
    serverVersion: serverVersion(),
  },
  (t) => [
    // Ids come from clients: a global key would reveal whether another user's id exists.
    primaryKey({ name: 'categories_pk', columns: [t.userId, t.id] }),
    uniqueIndex('categories_kind_name_active_uq')
      .on(t.userId, t.kind, sql`lower(${t.name})`)
      .where(sql`${t.deletedAt} is null`),
    index('categories_version_idx').on(t.userId, t.serverVersion),
    check('categories_kind_ck', kindCheck(t.kind)),
  ],
);

export const transactions = pgTable(
  'transactions',
  {
    userId: userId(),
    id: uuid('id').notNull(),
    kind: text('kind', { enum: ['income', 'expense'] }).notNull(),
    amountMinor: bigint('amount_minor', { mode: 'number' }).notNull(),
    currency: text('currency').notNull(),
    categoryId: uuid('category_id').notNull(),
    date: date('date', { mode: 'string' }).notNull(),
    note: text('note').notNull().default(''),
    createdAt: ts('created_at').notNull(),
    updatedAt: ts('updated_at').notNull(),
    deletedAt: ts('deleted_at'),
    serverVersion: serverVersion(),
  },
  (t) => [
    primaryKey({ name: 'transactions_pk', columns: [t.userId, t.id] }),
    // A transaction can only point at a category of the same user.
    foreignKey({
      name: 'transactions_category_fk',
      columns: [t.userId, t.categoryId],
      foreignColumns: [categories.userId, categories.id],
    }),
    index('transactions_version_idx').on(t.userId, t.serverVersion),
    index('transactions_category_idx').on(t.userId, t.categoryId),
    check('transactions_kind_ck', kindCheck(t.kind)),
    check(
      'transactions_amount_ck',
      sql`${t.amountMinor} > 0 and ${t.amountMinor} <= 10000000000000`,
    ),
    check('transactions_note_ck', sql`char_length(${t.note}) <= 500`),
    check('transactions_currency_ck', sql`${t.currency} ~ '^[A-Z]{3}$'`),
  ],
);

export const sessions = pgTable(
  'sessions',
  {
    /** Only the SHA-256 of the 256-bit token is stored. */
    tokenHash: bytea('token_hash').primaryKey(),
    userId: userId(),
    kind: text('kind', { enum: ['web', 'android'] }).notNull(),
    deviceHash: bytea('device_hash').notNull(),
    csrfSecret: text('csrf_secret'),
    createdAt: ts('created_at').notNull().defaultNow(),
    lastSeenAt: ts('last_seen_at').notNull().defaultNow(),
    idleExpiresAt: ts('idle_expires_at').notNull(),
    absoluteExpiresAt: ts('absolute_expires_at').notNull(),
  },
  (t) => [
    index('sessions_user_idx').on(t.userId),
    check('sessions_kind_ck', sql`${t.kind} in ('web', 'android')`),
  ],
);

/** Pending sign-ins (10 minutes); deleted on use. */
export const authRequests = pgTable(
  'auth_requests',
  {
    idHash: bytea('id_hash').primaryKey(),
    client: text('client', { enum: ['web', 'android'] }).notNull(),
    state: text('state').notNull(),
    nonce: text('nonce').notNull(),
    pkceVerifier: text('pkce_verifier').notNull(),
    deviceHash: bytea('device_hash').notNull(),
    appState: text('app_state'),
    appCodeChallenge: text('app_code_challenge'),
    expiresAt: ts('expires_at').notNull(),
  },
  (t) => [check('auth_requests_client_ck', sql`${t.client} in ('web', 'android')`)],
);

/** One-time codes for the Android app (60 seconds); deleted on use. */
export const authCodes = pgTable('auth_codes', {
  codeHash: bytea('code_hash').primaryKey(),
  userId: userId(),
  appCodeChallenge: text('app_code_challenge').notNull(),
  deviceHash: bytea('device_hash').notNull(),
  expiresAt: ts('expires_at').notNull(),
});

/** Push idempotency records (server design §7.5), kept 7 days. */
export const syncPushes = pgTable(
  'sync_pushes',
  {
    userId: userId(),
    pushId: uuid('push_id').notNull(),
    receivedAt: ts('received_at').notNull().defaultNow(),
    result: jsonb('result').notNull(),
  },
  (t) => [primaryKey({ name: 'sync_pushes_pk', columns: [t.userId, t.pushId] })],
);

/**
 * Audit log (SEC-S10). `user_id` has no foreign key: entries outlive a deleted account (without
 * data). No financial data, tokens or e-mail addresses in `detail`.
 */
export const auditLog = pgTable(
  'audit_log',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    at: ts('at').notNull().defaultNow(),
    event: text('event').notNull(),
    outcome: text('outcome').notNull(),
    userId: uuid('user_id'),
    ip: text('ip'),
    requestId: text('request_id'),
    detail: jsonb('detail').notNull().default({}),
  },
  (t) => [index('audit_log_at_idx').on(t.at)],
);
