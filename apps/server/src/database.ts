import { readFileSync } from 'node:fs';
import pg from 'pg';
import type { DatabaseConfig } from './config';

/**
 * A connection pool from the validated settings. The password comes from `DATABASE_URL`, from the
 * Docker secret named by `PGPASSWORD_FILE` (read once here), or from the driver's own `PG*`
 * variables. Connection errors on idle clients are logged, never thrown (they would crash the
 * process); the next query gets a fresh connection.
 */
export function createPool(
  config: DatabaseConfig,
  onIdleError: (err: Error) => void,
  applicationName = 'budget-server',
): pg.Pool {
  const password =
    config.passwordFile === undefined
      ? undefined
      : // The path is the operator's own setting (a Docker secret), validated at startup.
        // eslint-disable-next-line security/detect-non-literal-fs-filename
        readFileSync(config.passwordFile, 'utf8').replace(/\r?\n$/, '');
  const pool = new pg.Pool({
    ...(config.url === undefined ? {} : { connectionString: config.url }),
    ...(password === undefined ? {} : { password }),
    application_name: applicationName,
    max: 10,
    connectionTimeoutMillis: 5_000,
    idleTimeoutMillis: 30_000,
  });
  pool.on('error', onIdleError);
  return pool;
}
