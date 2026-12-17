import { migratePg, PG_SCHEMA_VERSION } from '@budget/db/pg';
import { ConfigError, loadDatabaseConfig } from './config';
import { createPool } from './database';

/**
 * The `migrate` command (server design §3): run by a one-shot container with the schema owner's
 * credentials before the app starts. Applies pending migrations and exits 0, or exits 1. The
 * running app never holds owner credentials.
 */
async function main() {
  let config;
  try {
    config = loadDatabaseConfig(process.env);
  } catch (err) {
    if (err instanceof ConfigError) {
      process.stderr.write(`${err.message}\n`);
      process.exit(1);
    }
    throw err;
  }
  const pool = createPool(config, () => undefined, 'budget-migrate');
  try {
    const applied = await migratePg(pool);
    process.stdout.write(
      applied.length === 0
        ? `Database schema is up to date (version ${String(PG_SCHEMA_VERSION)}).\n`
        : `Applied migration(s) ${applied.join(', ')}; schema version ${String(PG_SCHEMA_VERSION)}.\n`,
    );
  } catch (err) {
    // Postgres error messages can name tables and roles but carry no row data or credentials.
    process.stderr.write(
      `Migration failed: ${err instanceof Error ? err.message : 'unknown error'}\n`,
    );
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}

await main();
