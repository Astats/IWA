import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, inject } from 'vitest';
import { PgDatabase } from '../../src/pg';

/** A pool as `budget_app` plus the {@link PgDatabase} over it; closed after the file's tests. */
export function appDatabase() {
  const pool = new pg.Pool({ connectionString: inject('pgAppUrl'), max: 4 });
  afterAll(() => pool.end());
  return { pool, db: new PgDatabase(pool) };
}

/** A pool for another role (`budget_owner` or the superuser), closed after the file's tests. */
export function rolePool(which: 'pgOwnerUrl' | 'pgSuperUrl') {
  const pool = new pg.Pool({ connectionString: inject(which), max: 2 });
  afterAll(() => pool.end());
  return pool;
}

/** A fresh account: every test works on its own users, so tests never see each other's rows. */
export function newUser(db: PgDatabase): Promise<string> {
  return db.ensureUser({ issuer: 'https://idp.test', subject: randomUUID() });
}
