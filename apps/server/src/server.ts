import { PgDatabase } from '@budget/db/pg';
import { buildApp } from './app';
import { ConfigError, loadConfig } from './config';
import { createPool } from './database';

/** Process entry point: validate the environment, listen, and shut down cleanly on SIGTERM/SIGINT. */
async function main() {
  let config;
  try {
    config = loadConfig(process.env);
  } catch (err) {
    if (err instanceof ConfigError) {
      process.stderr.write(`${err.message}\n`);
      process.exit(1);
    }
    throw err;
  }

  // The pool exists before the app (readiness needs it); idle errors are logged once the app does.
  const onIdleError: { log?: (err: Error) => void } = {};
  const pool = createPool(config.database, (err) => onIdleError.log?.(err));
  const db = new PgDatabase(pool);
  const app = await buildApp({ config, readinessChecks: [() => db.checkReady()] });
  onIdleError.log = (err) => {
    app.log.error({ err }, 'idle database connection failed');
  };

  const shutdown = (signal: string) => {
    app.log.info({ signal }, 'shutting down');
    app
      .close()
      .then(() => pool.end())
      .then(
        () => process.exit(0),
        (err: unknown) => {
          app.log.error({ err }, 'shutdown failed');
          process.exit(1);
        },
      );
  };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);

  await app.listen({ host: config.host, port: config.port });
}

await main();
