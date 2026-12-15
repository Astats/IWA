import type { Pool, PoolClient } from 'pg';
import type { Migration } from '../migrator';
import { PG_MIGRATIONS } from './migrations.generated';

/** The schema version this build of the server expects (readiness compares against it). */
export const PG_SCHEMA_VERSION = PG_MIGRATIONS.length;

/** Arbitrary constant key: only one `migrate` run at a time per database. */
const MIGRATION_LOCK_KEY = 4_242_001;

const CREATE_MIGRATIONS_TABLE = `CREATE TABLE IF NOT EXISTS schema_migrations (
  version integer PRIMARY KEY,
  name text NOT NULL,
  applied_at timestamptz NOT NULL DEFAULT now()
)`;

type Queryable = Pick<PoolClient, 'query'>;

/** Highest applied migration (0 for an empty database). Read-only. */
export async function pgSchemaVersion(db: Queryable): Promise<number> {
  const exists = await db.query<{ t: string | null }>(
    "SELECT to_regclass('public.schema_migrations')::text AS t",
  );
  if (exists.rows[0]?.t == null) return 0;
  const res = await db.query<{ v: number | null }>(
    'SELECT MAX(version) AS v FROM schema_migrations',
  );
  return res.rows[0]?.v ?? 0;
}

/**
 * Applies pending migrations as the schema owner (`migrate` service, never the running app).
 * Each migration runs in its own transaction with its `schema_migrations` row; a session-level
 * advisory lock keeps two runs from interleaving. Returns the versions that were applied.
 */
export async function migratePg(
  pool: Pool,
  migrations: readonly Migration[] = PG_MIGRATIONS,
): Promise<number[]> {
  const sorted = [...migrations].sort((a, b) => a.version - b.version);
  sorted.forEach((m, i) => {
    if (m.version !== i + 1) throw new Error('Migration versions must be 1..n without gaps');
  });
  const client = await pool.connect();
  try {
    await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK_KEY]);
    try {
      await client.query(CREATE_MIGRATIONS_TABLE);
      const current = await pgSchemaVersion(client);
      if (current > sorted.length) {
        throw new Error(
          `Database schema version ${String(current)} is newer than this build (${String(sorted.length)})`,
        );
      }
      const applied: number[] = [];
      for (const m of sorted.filter((x) => x.version > current)) {
        await client.query('BEGIN');
        try {
          for (const statement of m.statements) await client.query(statement);
          await client.query('INSERT INTO schema_migrations (version, name) VALUES ($1, $2)', [
            m.version,
            m.name,
          ]);
          await client.query('COMMIT');
        } catch (err) {
          await client.query('ROLLBACK');
          throw err;
        }
        applied.push(m.version);
      }
      return applied;
    } finally {
      await client.query('SELECT pg_advisory_unlock($1)', [MIGRATION_LOCK_KEY]);
    }
  } finally {
    client.release();
  }
}
