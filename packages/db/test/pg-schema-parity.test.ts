import { getTableConfig as pgTable } from 'drizzle-orm/pg-core';
import { getTableConfig as sqliteTable } from 'drizzle-orm/sqlite-core';
import { describe, expect, it } from 'vitest';
import * as pg from '../src/pg/schema';
import * as sqlite from '../src/schema';

/**
 * Schema parity (BUILD_PLAN Step 5.2, server design §4.1): the synced Postgres tables have exactly
 * the SQLite columns plus `user_id` and `server_version`, with the same nullability and
 * compatible types. A column added on one side only fails here.
 */
const SERVER_ONLY = ['user_id', 'server_version'];

/** SQLite storage type → the Postgres types it may map to. */
const COMPATIBLE: Readonly<Record<string, readonly string[]>> = {
  SQLiteText: ['PgText', 'PgUUID', 'PgTimestamp', 'PgDateString'],
  SQLiteInteger: ['PgInteger', 'PgBigInt53'],
};

function columns(config: { columns: { name: string; notNull: boolean; columnType: string }[] }) {
  return Object.fromEntries(
    config.columns.map((c) => [c.name, { notNull: c.notNull, type: c.columnType }]),
  );
}

describe.each([
  ['categories', sqlite.categories, pg.categories],
  ['transactions', sqlite.transactions, pg.transactions],
] as const)('%s', (_name, sqliteDef, pgDef) => {
  const lite = columns(sqliteTable(sqliteDef));
  const server = columns(pgTable(pgDef));

  it('has the same columns plus user_id and server_version', () => {
    expect(Object.keys(server).sort()).toEqual([...Object.keys(lite), ...SERVER_ONLY].sort());
    for (const col of SERVER_ONLY) expect(server[col]?.notNull, col).toBe(true);
  });

  it('keeps nullability and uses compatible types', () => {
    for (const [name, col] of Object.entries(lite)) {
      expect(server[name]?.notNull, name).toBe(col.notNull);
      expect(COMPATIBLE[col.type], `${name}: ${col.type}`).toContain(server[name]?.type);
    }
  });
});

describe('server-only tables', () => {
  it('carry user_id with a cascading foreign key where they belong to a user', () => {
    for (const table of [pg.sessions, pg.authCodes, pg.syncPushes]) {
      const config = pgTable(table);
      const fk = config.foreignKeys.map((f) => f.reference());
      expect(
        fk.some((r) => r.foreignTable === pg.users && r.columns[0]?.name === 'user_id'),
        config.name,
      ).toBe(true);
    }
  });
});
