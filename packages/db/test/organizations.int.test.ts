import { readFile } from 'node:fs/promises';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { countAppliedMigrations, organizations, runMigrations } from '../src/index.ts';
import { createTestDatabase, type TestDatabase } from '../src/testing.ts';
import journal from '../migrations/meta/_journal.json' with { type: 'json' };

const MIGRATION_COUNT = journal.entries.length;

let t: TestDatabase;

beforeAll(async () => {
  t = await createTestDatabase();
});
afterAll(async () => {
  await t?.destroy();
});

describe('migrations', () => {
  it('apply cleanly to an empty database and are idempotent', async () => {
    expect(await countAppliedMigrations(t.db)).toBe(MIGRATION_COUNT);
    await runMigrations(t.db);
    expect(await countAppliedMigrations(t.db)).toBe(MIGRATION_COUNT);
  });

  it('repairs the missing sales.void permission only for existing system owners', async () => {
    const repair = await readFile(
      new URL('../migrations/0018_restore_owner_sales_void.sql', import.meta.url),
      'utf8',
    );
    await t.db.transaction(async (tx) => {
      const [org] = await tx
        .insert(organizations)
        .values({
          code: 'REPAIR',
          name: 'Permission repair test',
          baseCurrency: 'PKR',
          timezone: 'UTC',
        })
        .returning();
      await tx.execute(sql`
        INSERT INTO roles (org_id, code, name, is_system) VALUES
          (${org!.id}, 'owner', 'Owner', true), (${org!.id}, 'cashier', 'Cashier', false)
      `);
      await tx.execute(sql`DELETE FROM permissions WHERE code = 'sales.void'`);
      await tx.execute(sql.raw(repair));
      await tx.execute(sql.raw(repair));
      const grants = await tx.execute(sql`
        SELECT r.code FROM roles r JOIN role_permissions rp ON rp.role_id = r.id
        WHERE r.org_id = ${org!.id} AND rp.permission_code = 'sales.void'
      `);
      expect(grants.rows).toEqual([{ code: 'owner' }]);
    });
  });
});

describe('organizations constraints (enforced by PostgreSQL, not TypeScript)', () => {
  const base = { code: 'ACME', name: 'Acme Retail', baseCurrency: 'PKR', timezone: 'Asia/Karachi' };

  it('inserts a valid organization with a UUID v7 id and defaults', async () => {
    const [row] = await t.db.insert(organizations).values(base).returning();
    expect(row?.id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    expect(row?.status).toBe('ACTIVE');
    expect(row?.version).toBe(1);
  });

  it('rejects a duplicate code', async () => {
    await expect(t.db.insert(organizations).values(base)).rejects.toMatchObject({
      cause: { code: '23505', constraint: 'organizations_code_uq' },
    });
  });

  it.each([
    ['lower-case currency', { baseCurrency: 'pkr' }, 'organizations_base_currency_chk'],
    ['invalid code', { code: 'bad code' }, 'organizations_code_chk'],
    ['blank name', { name: '   ' }, 'organizations_name_chk'],
    ['unknown status', { status: 'DELETED' }, 'organizations_status_chk'],
  ])('rejects %s', async (_label, override, constraint) => {
    await expect(
      t.db.insert(organizations).values({ ...base, code: 'X1', ...override }),
    ).rejects.toMatchObject({ cause: { code: '23514', constraint } });
  });
});

describe('type parsing', () => {
  it('returns DATE and NUMERIC as exact strings', async () => {
    const result = await t.db.execute<{ d: unknown; n: unknown }>(
      sql`select date '2026-02-28' as d, 12345678901234.123456::numeric(20,6) as n`,
    );
    expect(result.rows[0]).toEqual({ d: '2026-02-28', n: '12345678901234.123456' });
  });
});
