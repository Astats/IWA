import { idSchema } from '@budget/core';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Pool } from 'pg';
import { PG_SCHEMA_VERSION, pgSchemaVersion } from './migrator';
import { users } from './schema';
import { one, UserScope } from './sync-store';

/** Postgres `statement_timeout` for app queries (server design §7.9). */
export const STATEMENT_TIMEOUT_MS = 5_000;

export interface OidcIdentity {
  readonly issuer: string;
  readonly subject: string;
  readonly email?: string | null;
  readonly displayName?: string | null;
}

/**
 * The server's data access over a pool connected as `budget_app` (not the owner, no BYPASSRLS).
 * There is no exported way to read or write synced rows without a user: everything goes through
 * {@link withUser} (server design §4.3).
 */
export class PgDatabase {
  constructor(private readonly pool: Pool) {}

  /**
   * Runs `fn` in one transaction for one user: sets `app.user_id` (row-level security) and the
   * statement timeout for that transaction only, commits when `fn` resolves, rolls back when it
   * throws.
   */
  async withUser<T>(userId: string, fn: (scope: UserScope) => Promise<T>): Promise<T> {
    const id = idSchema.parse(userId);
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      try {
        await client.query(
          "SELECT set_config('app.user_id', $1, true), set_config('statement_timeout', $2, true)",
          [id, String(STATEMENT_TIMEOUT_MS)],
        );
        const result = await fn(new UserScope(drizzle(client), id));
        await client.query('COMMIT');
        return result;
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      }
    } finally {
      client.release();
    }
  }

  /**
   * Finds or creates the account for an OIDC identity `(iss, sub)` and records the sign-in.
   * E-mail and name are display data only (they change and get reused). Returns the user id.
   */
  async ensureUser(identity: OidcIdentity): Promise<string> {
    const db = drizzle(this.pool);
    const now = new Date();
    const [row] = await db
      .insert(users)
      .values({
        oidcIssuer: identity.issuer,
        oidcSubject: identity.subject,
        email: identity.email ?? null,
        displayName: identity.displayName ?? null,
        lastLoginAt: now,
      })
      .onConflictDoUpdate({
        target: [users.oidcIssuer, users.oidcSubject],
        set: {
          email: identity.email ?? null,
          displayName: identity.displayName ?? null,
          lastLoginAt: now,
        },
      })
      .returning({ id: users.id });
    return one(row).id;
  }

  /** Throws unless Postgres answers and the schema is at the version this build expects. */
  async checkReady(expected: number = PG_SCHEMA_VERSION): Promise<void> {
    const version = await pgSchemaVersion(this.pool);
    if (version !== expected) {
      throw new Error(`Database schema version ${String(version)}, expected ${String(expected)}`);
    }
    await drizzle(this.pool).execute(sql`SELECT 1`);
  }
}
