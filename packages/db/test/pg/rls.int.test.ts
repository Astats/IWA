import { aCategory, aTransaction } from '@budget/core/testing';
import type pg from 'pg';
import { describe, expect, it } from 'vitest';
import { migratePg, PG_SCHEMA_VERSION } from '../../src/pg';
import { appDatabase, newUser, rolePool } from './helpers';

const { db, pool } = appDatabase();
const ownerPool = rolePool('pgOwnerUrl');
const superPool = rolePool('pgSuperUrl');

/** Two users with one category and one transaction each, written through the store. */
async function twoUsersWithData() {
  const alice = await newUser(db);
  const bob = await newUser(db);
  for (const user of [alice, bob]) {
    const category = aCategory({ kind: 'expense', name: 'Food' });
    await db.withUser(user, async (s) => {
      await s.writeCategory(category);
      await s.writeTransaction(aTransaction({ kind: 'expense', categoryId: category.id }));
    });
  }
  return { alice, bob };
}

/** Runs raw SQL as `budget_app` in one transaction, optionally with `app.user_id` set. */
type Query = <R extends pg.QueryResultRow = pg.QueryResultRow>(
  text: string,
  values?: unknown[],
) => Promise<pg.QueryResult<R>>;

async function asApp<T>(userId: string | null, fn: (q: Query) => Promise<T>) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    if (userId) await client.query("SELECT set_config('app.user_id', $1, true)", [userId]);
    const result = await fn((text, values) => client.query(text, values));
    await client.query('ROLLBACK');
    return result;
  } finally {
    client.release();
  }
}

describe('row-level security (SEC-S16)', () => {
  it('returns no rows to a raw query without a user context', async () => {
    await twoUsersWithData();
    for (const table of ['categories', 'transactions', 'sessions', 'sync_pushes']) {
      const { rows } = await pool.query<{ n: string }>(`SELECT count(*) AS n FROM ${table}`);
      expect(rows[0]?.n, table).toBe('0');
    }
    // The data is there: the superuser (not subject to RLS) sees it.
    const { rows } = await superPool.query<{ n: string }>('SELECT count(*) AS n FROM transactions');
    expect(Number(rows[0]?.n)).toBeGreaterThanOrEqual(2);
  });

  it('also returns nothing after a previous transaction set and released the user', async () => {
    const { alice } = await twoUsersWithData();
    const client = await pool.connect();
    try {
      // A pooled connection that served Alice must not leak her context to the next caller.
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.user_id', $1, true)", [alice]);
      await client.query('COMMIT');
      const { rows } = await client.query<{ n: string }>('SELECT count(*) AS n FROM categories');
      expect(rows[0]?.n).toBe('0');
    } finally {
      client.release();
    }
  });

  it('with user A set, a query without a user_id filter sees only A’s rows', async () => {
    const { alice, bob } = await twoUsersWithData();
    const owners = await asApp(alice, async (q) => {
      const { rows } = await q<{ user_id: string }>(
        'SELECT user_id FROM transactions UNION ALL SELECT user_id FROM categories',
      );
      return new Set(rows.map((r) => r.user_id));
    });
    expect(owners).toEqual(new Set([alice]));
    expect(owners.has(bob)).toBe(false);
  });

  it('refuses to write, update or delete another user’s rows', async () => {
    const { alice, bob } = await twoUsersWithData();
    await asApp(alice, async (q) => {
      // INSERT with B's user_id violates WITH CHECK.
      await expect(
        q(
          `INSERT INTO categories (user_id, id, name, kind, color, icon, created_at, updated_at)
           VALUES ($1, gen_random_uuid(), 'x', 'income', '#000000', 'tag', now(), now())`,
          [bob],
        ),
      ).rejects.toMatchObject({ code: '42501' });
    });
    const changed = await asApp(alice, async (q) => {
      const u = await q('UPDATE transactions SET note = $2 WHERE user_id = $1', [bob, 'hacked']);
      const d = await q('DELETE FROM categories WHERE user_id = $1', [bob]);
      return (u.rowCount ?? 0) + (d.rowCount ?? 0);
    });
    expect(changed).toBe(0);
    // Moving one's own row to another user is refused too.
    await asApp(alice, async (q) => {
      await expect(
        q('UPDATE categories SET user_id = $1 WHERE user_id = $2', [bob, alice]),
      ).rejects.toMatchObject({ code: '42501' });
    });
  });

  it('the app role is not the owner, cannot bypass RLS and cannot change the schema', async () => {
    const { rows: roles } = await superPool.query<{
      rolbypassrls: boolean;
      rolsuper: boolean;
      rolcreaterole: boolean;
    }>("SELECT rolbypassrls, rolsuper, rolcreaterole FROM pg_roles WHERE rolname = 'budget_app'");
    expect(roles).toEqual([{ rolbypassrls: false, rolsuper: false, rolcreaterole: false }]);

    const { rows: owners } = await superPool.query<{ tablename: string; tableowner: string }>(
      "SELECT tablename, tableowner FROM pg_tables WHERE schemaname = 'public'",
    );
    expect(owners.length).toBeGreaterThan(0);
    for (const t of owners) expect(t.tableowner, t.tablename).toBe('budget_owner');

    const { rows: rls } = await superPool.query<{
      relname: string;
      relrowsecurity: boolean;
      relforcerowsecurity: boolean;
    }>(
      `SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class
       WHERE relname IN ('categories', 'transactions', 'sessions', 'sync_pushes') ORDER BY relname`,
    );
    expect(rls.every((r) => r.relrowsecurity && r.relforcerowsecurity)).toBe(true);
    expect(rls).toHaveLength(4);

    for (const ddl of [
      'DROP TABLE transactions',
      'ALTER TABLE categories DISABLE ROW LEVEL SECURITY',
      'TRUNCATE categories CASCADE',
      'CREATE TABLE evil (id int)',
      'DROP POLICY categories_user ON categories',
      "UPDATE schema_migrations SET name = 'x'",
    ]) {
      await expect(pool.query(ddl), ddl).rejects.toMatchObject({ code: '42501' });
    }
  });

  it('applies the policy to the owner too (FORCE), so only the superuser bypasses it', async () => {
    await twoUsersWithData();
    const { rows } = await ownerPool.query<{ n: string }>('SELECT count(*) AS n FROM categories');
    expect(rows[0]?.n).toBe('0');
  });
});

describe('migrations and readiness', () => {
  it('reports ready at the expected schema version', async () => {
    await expect(db.checkReady()).resolves.toBeUndefined();
    await expect(db.checkReady(PG_SCHEMA_VERSION + 1)).rejects.toThrow(/schema version/);
  });

  it('is idempotent: a second run as the owner applies nothing', async () => {
    expect(await migratePg(ownerPool)).toEqual([]);
  });

  it('applied every bundled migration once', async () => {
    const { rows } = await pool.query<{ version: number }>(
      'SELECT version FROM schema_migrations ORDER BY version',
    );
    expect(rows.map((r) => r.version)).toEqual(
      Array.from({ length: PG_SCHEMA_VERSION }, (_, i) => i + 1),
    );
  });
});
