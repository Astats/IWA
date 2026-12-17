import { defineProject } from 'vitest/config';

/**
 * Postgres integration tests (TEST_PLAN L3c): a real PostgreSQL in Docker via Testcontainers.
 * Run with `pnpm test:server`; CI runs them in the coverage job. Needs a running Docker daemon.
 */
export default defineProject({
  test: {
    name: 'db-pg',
    environment: 'node',
    include: ['test/pg/**/*.int.test.ts'],
    globalSetup: ['test/pg/global-setup.ts'],
    testTimeout: 30_000,
    hookTimeout: 180_000,
  },
});
