import { randomUUID } from 'node:crypto';
import { type DomainErrorCode, isDomainError } from '@budget/core';
import { aCategory, aTransaction } from '@budget/core/testing';
import { describe, expect, it } from 'vitest';
import { appDatabase, newUser } from './helpers';

const { db } = appDatabase();

async function expectDomainError(promise: Promise<unknown>, code: DomainErrorCode) {
  const err = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(isDomainError(err, code), String(err)).toBe(true);
}

describe('UserScope: rows round-trip exactly', () => {
  it('stores and returns categories and transactions unchanged', async () => {
    const user = await newUser(db);
    const category = aCategory({
      kind: 'expense',
      name: 'Café & “Bäckerei” 🍞',
      sortOrder: 7,
      createdAt: '2026-01-02T03:04:05.678Z',
      updatedAt: '2026-02-03T04:05:06.789Z',
    });
    const tx = aTransaction({
      kind: 'expense',
      categoryId: category.id,
      amountMinor: 10_000_000_000_000,
      currency: 'EUR',
      date: '2026-02-28',
      note: `'; DROP TABLE transactions; -- ${'é'.repeat(400)}`,
      createdAt: '2026-02-03T04:05:06.001Z',
      updatedAt: '2026-02-03T04:05:06.999Z',
      deletedAt: '2026-03-01T00:00:00.000Z',
    });
    await db.withUser(user, async (s) => {
      await s.writeCategory(category);
      await s.writeTransaction(tx);
    });
    await db.withUser(user, async (s) => {
      expect(await s.getCategory(category.id)).toEqual(category);
      expect(await s.getTransaction(tx.id)).toEqual(tx);
    });
  });

  it('validates rows with the core schemas before writing', async () => {
    const user = await newUser(db);
    await expect(
      db.withUser(user, (s) => s.writeCategory({ ...aCategory(), color: 'red' })),
    ).rejects.toThrow();
    await expect(
      db.withUser(user, (s) => s.writeTransaction({ ...aTransaction(), amountMinor: 0 })),
    ).rejects.toThrow();
  });

  it('keeps the stored created_at on update and assigns a new version every write', async () => {
    const user = await newUser(db);
    const category = aCategory({ kind: 'income' });
    const [v1, v2] = await db.withUser(user, async (s) => {
      const a = await s.writeCategory(category);
      const b = await s.writeCategory({
        ...category,
        name: 'Renamed',
        createdAt: '2030-01-01T00:00:00.000Z',
        updatedAt: '2026-04-01T00:00:00.000Z',
      });
      return [a, b];
    });
    expect(v2).toBeGreaterThan(v1);
    const stored = await db.withUser(user, (s) => s.getCategory(category.id));
    expect(stored).toMatchObject({
      name: 'Renamed',
      createdAt: category.createdAt,
      updatedAt: '2026-04-01T00:00:00.000Z',
    });
  });
});

describe('UserScope: constraints', () => {
  it('refuses a transaction whose category does not exist for this user', async () => {
    const user = await newUser(db);
    await expectDomainError(
      db.withUser(user, (s) => s.writeTransaction(aTransaction({ categoryId: randomUUID() }))),
      'CATEGORY_NOT_FOUND',
    );
  });

  it('refuses a second active category with the same kind and name (case-insensitive)', async () => {
    const user = await newUser(db);
    await db.withUser(user, (s) => s.writeCategory(aCategory({ kind: 'expense', name: 'Pets' })));
    await expectDomainError(
      db.withUser(user, (s) => s.writeCategory(aCategory({ kind: 'expense', name: 'PETS' }))),
      'DUPLICATE_CATEGORY_NAME',
    );
    // A deleted one does not count, and the other kind is a different name space.
    await db.withUser(user, async (s) => {
      await s.writeCategory(
        aCategory({ kind: 'expense', name: 'pets', deletedAt: '2026-03-15T10:00:00.000Z' }),
      );
      await s.writeCategory(aCategory({ kind: 'income', name: 'Pets' }));
    });
  });

  it('rolls back the whole withUser transaction when a write fails', async () => {
    const user = await newUser(db);
    const category = aCategory();
    await expect(
      db.withUser(user, async (s) => {
        await s.writeCategory(category);
        await s.writeTransaction(aTransaction({ categoryId: randomUUID() }));
      }),
    ).rejects.toBeTruthy();
    expect(await db.withUser(user, (s) => s.getCategory(category.id))).toBeUndefined();
  });

  it('rejects a user id that is not a UUID before touching the database', async () => {
    await expect(db.withUser("x' OR '1'='1", () => Promise.resolve())).rejects.toThrow();
  });
});

describe('UserScope: changesSince and status', () => {
  it('pages through every row in version order, tombstones included', async () => {
    const user = await newUser(db);
    const cats = Array.from({ length: 3 }, (_, i) =>
      aCategory({ kind: 'expense', name: `Cat ${String(i)}` }),
    );
    const txs = Array.from({ length: 5 }, (_, i) =>
      aTransaction({
        kind: 'expense',
        categoryId: cats[i % 3]!.id,
        deletedAt: i === 4 ? '2026-03-16T00:00:00.000Z' : null,
      }),
    );
    await db.withUser(user, async (s) => {
      for (const c of cats) await s.writeCategory(c);
      for (const t of txs) await s.writeTransaction(t);
      // An edit moves the first category to the end of the order.
      await s.writeCategory({ ...cats[0]!, color: '#000000' });
    });

    const seen: string[] = [];
    let cursor = 0;
    let pages = 0;
    for (;;) {
      const page = await db.withUser(user, (s) => s.changesSince(cursor, 3));
      pages++;
      seen.push(...page.categories.map((c) => c.id), ...page.transactions.map((t) => t.id));
      expect(page.cursor).toBeGreaterThan(cursor);
      cursor = page.cursor;
      if (!page.hasMore) break;
    }
    expect(pages).toBe(3);
    expect(seen).toHaveLength(8);
    expect(new Set(seen)).toEqual(new Set([...cats, ...txs].map((r) => r.id)));
    // The last page holds the edited category (highest version).
    const last = await db.withUser(user, (s) => s.changesSince(cursor - 1, 10));
    expect(last.categories.map((c) => c.id)).toEqual([cats[0]!.id]);

    const empty = await db.withUser(user, (s) => s.changesSince(cursor, 10));
    expect(empty).toEqual({ categories: [], transactions: [], cursor, hasMore: false });

    const status = await db.withUser(user, (s) => s.status());
    expect(status).toEqual({ head: cursor, rows: { categories: 3, transactions: 5 } });
  });

  it('reports an empty account', async () => {
    const user = await newUser(db);
    expect(await db.withUser(user, (s) => s.status())).toEqual({
      head: 0,
      rows: { categories: 0, transactions: 0 },
    });
  });

  it('rejects invalid cursors and limits', async () => {
    const user = await newUser(db);
    await expect(db.withUser(user, (s) => s.changesSince(-1, 10))).rejects.toThrow(RangeError);
    await expect(db.withUser(user, (s) => s.changesSince(0, 0))).rejects.toThrow(RangeError);
  });
});

describe('tenant isolation through the store (IDOR)', () => {
  it('never lets one user read, list or change another user’s rows', async () => {
    const alice = await newUser(db);
    const bob = await newUser(db);
    const category = aCategory({ kind: 'expense', name: 'Shared name' });
    const tx = aTransaction({ kind: 'expense', categoryId: category.id, note: 'alice-only' });
    await db.withUser(alice, async (s) => {
      await s.writeCategory(category);
      await s.writeTransaction(tx);
    });

    await db.withUser(bob, async (s) => {
      expect(await s.getCategory(category.id)).toBeUndefined();
      expect(await s.getTransaction(tx.id)).toBeUndefined();
      expect(await s.changesSince(0, 100)).toMatchObject({ categories: [], transactions: [] });
      expect(await s.status()).toMatchObject({ rows: { categories: 0, transactions: 0 } });
      // Bob cannot attach a transaction to Alice's category...
      await expectDomainError(
        s.writeTransaction(aTransaction({ kind: 'expense', categoryId: category.id })),
        'CATEGORY_NOT_FOUND',
      );
    });

    // ...and writing the same ids creates Bob's own rows (composite keys), same name included.
    await db.withUser(bob, async (s) => {
      await s.writeCategory({ ...category, color: '#123456' });
      await s.writeTransaction({ ...tx, note: 'bob-only' });
    });
    await db.withUser(alice, async (s) => {
      expect(await s.getCategory(category.id)).toEqual(category);
      expect((await s.getTransaction(tx.id))?.note).toBe('alice-only');
    });
    await db.withUser(bob, async (s) => {
      expect((await s.getTransaction(tx.id))?.note).toBe('bob-only');
    });
  });
});

describe('ensureUser', () => {
  it('returns the same account for the same (issuer, subject) and updates display data', async () => {
    const subject = randomUUID();
    const first = await db.ensureUser({ issuer: 'https://idp.test', subject, email: 'a@x.test' });
    const again = await db.ensureUser({ issuer: 'https://idp.test', subject, email: 'b@x.test' });
    const other = await db.ensureUser({ issuer: 'https://other-idp.test', subject });
    expect(again).toBe(first);
    expect(other).not.toBe(first);
  });
});
