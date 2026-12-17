import { defineProject } from 'vitest/config';

export default defineProject({
  test: {
    name: 'db',
    environment: 'node',
    include: ['src/**/*.test.ts', 'test/**/*.test.ts'],
    // Postgres integration tests need Docker: project db-pg (vitest.pg.config.ts).
    exclude: ['**/*.int.test.ts', '**/node_modules/**'],
  },
});
