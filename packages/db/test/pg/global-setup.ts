import { randomBytes } from 'node:crypto';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import pg from 'pg';
import type { TestProject } from 'vitest/node';
import { migratePg } from '../../src/pg/migrator';

declare module 'vitest' {
  export interface ProvidedContext {
    /** Connection string for `budget_app` (data access only, row-level security applies). */
    pgAppUrl: string;
    /** Connection string for `budget_owner` (owns the schema; used by migrations only). */
    pgOwnerUrl: string;
    /** Connection string for the container's superuser, on the `budget` database. */
    pgSuperUrl: string;
  }
}

/** The image the self-hosting compose file uses (Step 5.5). */
export const POSTGRES_IMAGE = 'postgres:18-alpine';

const secret = () => randomBytes(18).toString('base64url');

let container: StartedPostgreSqlContainer | undefined;

/**
 * Starts one Postgres for the whole run and prepares it the way production does (server design
 * §3): roles `budget_owner` (owns the database, runs migrations) and `budget_app` (LOGIN,
 * NOBYPASSRLS), then the migrations as the owner.
 */
export default async function setup(project: TestProject) {
  container = await new PostgreSqlContainer(POSTGRES_IMAGE)
    .withDatabase('postgres')
    .withUsername('postgres')
    .withPassword(secret())
    .start();

  const host = container.getHost();
  const port = container.getPort();
  const url = (user: string, password: string, database: string) =>
    `postgres://${user}:${encodeURIComponent(password)}@${host}:${String(port)}/${database}`;
  const superPassword = container.getPassword();
  const ownerPassword = secret();
  const appPassword = secret();

  const admin = new pg.Client({ connectionString: url('postgres', superPassword, 'postgres') });
  await admin.connect();
  try {
    // Role names are fixed and passwords generated here; format() quotes the literals.
    await admin.query(
      `DO $$ BEGIN
         EXECUTE format('CREATE ROLE budget_owner LOGIN PASSWORD %L', '${ownerPassword}');
         EXECUTE format('CREATE ROLE budget_app LOGIN NOBYPASSRLS PASSWORD %L', '${appPassword}');
       END $$`,
    );
    await admin.query('CREATE DATABASE budget OWNER budget_owner');
  } finally {
    await admin.end();
  }

  const ownerPool = new pg.Pool({ connectionString: url('budget_owner', ownerPassword, 'budget') });
  try {
    await migratePg(ownerPool);
  } finally {
    await ownerPool.end();
  }

  project.provide('pgAppUrl', url('budget_app', appPassword, 'budget'));
  project.provide('pgOwnerUrl', url('budget_owner', ownerPassword, 'budget'));
  project.provide('pgSuperUrl', url('postgres', superPassword, 'budget'));

  return async () => {
    await container?.stop();
  };
}
