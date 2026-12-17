import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createPool } from './database';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** Pool options as node-postgres stores them; creating a pool does not connect. */
function optionsOf(pool: ReturnType<typeof createPool>) {
  return (pool as unknown as { options: Record<string, unknown> }).options;
}

describe('createPool', () => {
  it('uses DATABASE_URL and the pool limits', async () => {
    const pool = createPool({ url: 'postgres://app:pw@db:5432/budget' }, () => undefined);
    expect(optionsOf(pool)).toMatchObject({
      connectionString: 'postgres://app:pw@db:5432/budget',
      application_name: 'budget-server',
      max: 10,
      connectionTimeoutMillis: 5_000,
    });
    await pool.end();
  });

  it('reads the password from PGPASSWORD_FILE without its trailing newline', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'budget-pw-'));
    dirs.push(dir);
    const file = path.join(dir, 'pg_app_password');
    writeFileSync(file, 's3cret value\n');
    const pool = createPool({ passwordFile: file }, () => undefined, 'budget-migrate');
    expect(optionsOf(pool)).toMatchObject({
      password: 's3cret value',
      application_name: 'budget-migrate',
    });
    expect(optionsOf(pool)).not.toHaveProperty('connectionString');
    await pool.end();
  });

  it('reports idle connection errors instead of crashing the process', async () => {
    const errors: Error[] = [];
    const pool = createPool({ url: 'postgres://app@db/budget' }, (err) => errors.push(err));
    pool.emit('error', new Error('terminating connection due to administrator command'));
    expect(errors).toHaveLength(1);
    await pool.end();
  });
});
