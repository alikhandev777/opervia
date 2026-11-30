/**
 * Database-level financial integrity (spec §7): these rules must hold even for direct SQL that
 * bypasses the API. Each test runs raw SQL against a freshly migrated database.
 */
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDatabase, type TestDatabase } from '../src/testing.ts';

let t: TestDatabase;
const ids = {
  org: '01930000-0000-7000-8000-000000000001',
  otherOrg: '01930000-0000-7000-8000-000000000002',
  user: '01930000-0000-7000-8000-000000000010',
  year: '01930000-0000-7000-8000-000000000020',
  openPeriod: '01930000-0000-7000-8000-000000000021',
  closedPeriod: '01930000-0000-7000-8000-000000000022',
  cash: '01930000-0000-7000-8000-000000000030',
  equity: '01930000-0000-7000-8000-000000000031',
  header: '01930000-0000-7000-8000-000000000032',
  otherOrgAccount: '01930000-0000-7000-8000-000000000033',
};
let seq = 0;

async function q(sqlText: string, params: unknown[] = []) {
  return t.pool.query(sqlText, params);
}

/** Runs statements in one transaction so deferred constraint triggers fire at COMMIT. */
async function tx(work: (c: pg.PoolClient) => Promise<void>) {
  const client = await t.pool.connect();
  try {
    await client.query('begin');
    await work(client);
    await client.query('commit');
  } catch (error) {
    await client.query('rollback').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

async function draft(lines: [string, string, string][], businessDate = '2026-01-15') {
  const id = `01930000-0000-7000-8000-${String(1000 + ++seq).padStart(12, '0')}`;
  await q(
    `insert into journal_entries (id, org_id, business_date, description, currency, created_by)
     values ($1, $2, $3, 'test', 'PKR', $4)`,
    [id, ids.org, businessDate, ids.user],
  );
  let n = 0;
  for (const [account, debit, credit] of lines) {
    await q(
      `insert into journal_lines (org_id, id, journal_entry_id, line_no, account_id, debit, credit)
       values ($1, gen_random_uuid(), $2, $3, $4, $5, $6)`,
      [ids.org, id, ++n, account, debit, credit],
    );
  }
  return id;
}

const postSql = `update journal_entries set status = 'POSTED', entry_number = $2, fiscal_period_id = $3,
  total_debit = $4, total_credit = $5, posted_at = now(), posted_by = $6 where id = $1`;

async function post(id: string, totals: [string, string], period = ids.openPeriod) {
  await tx(async (c) => {
    await c.query(postSql, [id, `JV-${id.slice(-6)}`, period, totals[0], totals[1], ids.user]);
  });
}

beforeAll(async () => {
  t = await createTestDatabase();
  await q(
    `insert into organizations (id, code, name, base_currency, timezone) values
    ($1, 'ORG1', 'Org 1', 'PKR', 'UTC'), ($2, 'ORG2', 'Org 2', 'PKR', 'UTC')`,
    [ids.org, ids.otherOrg],
  );
  await q(
    `insert into users (id, email, email_normalized, display_name, password_hash)
    values ($1, 'a@test.local', 'a@test.local', 'A', '$argon2id$v=19$m=19456,t=2,p=1$x$y')`,
    [ids.user],
  );
  await q(
    `insert into fiscal_years (id, org_id, code, start_date, end_date) values ($1, $2, 'FY2026', '2026-01-01', '2026-12-31')`,
    [ids.year, ids.org],
  );
  await q(
    `insert into fiscal_periods (id, org_id, fiscal_year_id, period_no, start_date, end_date, status) values
    ($1, $3, $4, 1, '2026-01-01', '2026-01-31', 'OPEN'),
    ($2, $3, $4, 2, '2026-02-01', '2026-02-28', 'CLOSED')`,
    [ids.openPeriod, ids.closedPeriod, ids.org, ids.year],
  );
  await q(
    `insert into accounts (id, org_id, code, name, account_type, normal_balance, is_posting) values
    ($1, $5, '1000', 'Cash', 'ASSET', 'DEBIT', true),
    ($2, $5, '3000', 'Equity', 'EQUITY', 'CREDIT', true),
    ($3, $5, '1', 'Assets', 'ASSET', 'DEBIT', false),
    ($4, $6, '1000', 'Other org cash', 'ASSET', 'DEBIT', true)`,
    [ids.cash, ids.equity, ids.header, ids.otherOrgAccount, ids.org, ids.otherOrg],
  );
});

afterAll(async () => {
  await t?.destroy();
});

describe('posting', () => {
  it('accepts a balanced entry and rejects any later change to it', async () => {
    const id = await draft([
      [ids.cash, '100', '0'],
      [ids.equity, '0', '100'],
    ]);
    await post(id, ['100', '100']);
    await expect(
      q(`update journal_lines set debit = 90 where journal_entry_id = $1 and line_no = 1`, [id]),
    ).rejects.toMatchObject({ code: 'ERP01' });
    await expect(
      q(`delete from journal_lines where journal_entry_id = $1`, [id]),
    ).rejects.toMatchObject({ code: 'ERP01' });
    await expect(
      q(
        `insert into journal_lines (org_id, journal_entry_id, line_no, account_id, debit, credit) values ($1, $2, 9, $3, 1, 0)`,
        [ids.org, id, ids.cash],
      ),
    ).rejects.toMatchObject({ code: 'ERP01' });
    await expect(
      q(`update journal_entries set description = 'tampered' where id = $1`, [id]),
    ).rejects.toMatchObject({ code: 'ERP01' });
    await expect(
      q(`update journal_entries set status = 'DRAFT' where id = $1`, [id]),
    ).rejects.toMatchObject({ code: 'ERP01' });
    await expect(q(`delete from journal_entries where id = $1`, [id])).rejects.toMatchObject({
      code: 'ERP01',
    });
  });

  it('rejects an unbalanced entry at commit (deferred constraint)', async () => {
    const id = await draft([
      [ids.cash, '100', '0'],
      [ids.equity, '0', '90'],
    ]);
    await expect(post(id, ['100', '90'])).rejects.toMatchObject({ code: 'ERP02' });
    const { rows } = await q(`select status from journal_entries where id = $1`, [id]);
    expect(rows[0]?.status).toBe('DRAFT');
  });

  it('rejects a posted entry with zero or one line, or header totals that disagree', async () => {
    await expect(post(await draft([]), ['0', '0'])).rejects.toMatchObject({ code: 'ERP02' });
    await expect(post(await draft([[ids.cash, '5', '0']]), ['5', '5'])).rejects.toMatchObject({
      code: 'ERP02',
    });
    const id = await draft([
      [ids.cash, '100', '0'],
      [ids.equity, '0', '100'],
    ]);
    await expect(post(id, ['101', '101'])).rejects.toMatchObject({ code: 'ERP02' });
  });

  it('rejects lines on header (non-posting) accounts', async () => {
    const id = await draft([
      [ids.header, '10', '0'],
      [ids.equity, '0', '10'],
    ]);
    await expect(post(id, ['10', '10'])).rejects.toMatchObject({ code: 'ERP02' });
  });

  it('rejects posting into a closed period or a period that does not contain the date', async () => {
    const feb = await draft(
      [
        [ids.cash, '10', '0'],
        [ids.equity, '0', '10'],
      ],
      '2026-02-10',
    );
    await expect(post(feb, ['10', '10'], ids.closedPeriod)).rejects.toMatchObject({
      code: 'ERP04',
    });
    const mismatch = await draft(
      [
        [ids.cash, '10', '0'],
        [ids.equity, '0', '10'],
      ],
      '2026-02-10',
    );
    await expect(post(mismatch, ['10', '10'], ids.openPeriod)).rejects.toMatchObject({
      code: 'ERP04',
    });
  });

  it('never accepts entries inserted directly as POSTED', async () => {
    await expect(
      q(
        `insert into journal_entries (org_id, business_date, description, currency, created_by, status, entry_number)
         values ($1, '2026-01-10', 'x', 'PKR', $2, 'POSTED', 'X-1')`,
        [ids.org, ids.user],
      ),
    ).rejects.toMatchObject({ code: 'ERP01' });
  });

  it('allows the reversal link to be set exactly once', async () => {
    const original = await draft([
      [ids.cash, '20', '0'],
      [ids.equity, '0', '20'],
    ]);
    await post(original, ['20', '20']);
    const reversal = await draft([
      [ids.equity, '20', '0'],
      [ids.cash, '0', '20'],
    ]);
    await tx(async (c) => {
      await c.query(
        `update journal_entries set reversal_of_entry_id = $2, kind = 'REVERSAL' where id = $1`,
        [reversal, original],
      );
      await c.query(postSql, [
        reversal,
        `JV-R-${reversal.slice(-4)}`,
        ids.openPeriod,
        '20',
        '20',
        ids.user,
      ]);
      await c.query(`update journal_entries set reversed_by_entry_id = $2 where id = $1`, [
        original,
        reversal,
      ]);
    });
    await expect(
      q(`update journal_entries set reversed_by_entry_id = null where id = $1`, [original]),
    ).rejects.toMatchObject({ code: 'ERP01' });
    // A second reversal of the same entry violates the unique reversal link.
    const second = await draft([
      [ids.equity, '20', '0'],
      [ids.cash, '0', '20'],
    ]);
    await expect(
      q(`update journal_entries set reversal_of_entry_id = $2 where id = $1`, [second, original]),
    ).rejects.toMatchObject({ code: '23505' });
  });

  it('enforces one positive side per line and tenant-qualified accounts', async () => {
    const id = await draft([]);
    await expect(
      q(
        `insert into journal_lines (org_id, journal_entry_id, line_no, account_id, debit, credit) values ($1, $2, 1, $3, 5, 5)`,
        [ids.org, id, ids.cash],
      ),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      q(
        `insert into journal_lines (org_id, journal_entry_id, line_no, account_id, debit, credit) values ($1, $2, 1, $3, -5, 0)`,
        [ids.org, id, ids.cash],
      ),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      q(
        `insert into journal_lines (org_id, journal_entry_id, line_no, account_id, debit, credit) values ($1, $2, 1, $3, 5, 0)`,
        [ids.org, id, ids.otherOrgAccount],
      ),
    ).rejects.toMatchObject({ code: '23503' });
  });
});

describe('fiscal calendar and platform tables', () => {
  it('rejects overlapping fiscal years and periods outside their year', async () => {
    await expect(
      q(
        `insert into fiscal_years (org_id, code, start_date, end_date) values ($1, 'FY2026B', '2026-06-01', '2027-05-31')`,
        [ids.org],
      ),
    ).rejects.toMatchObject({ code: '23P01' });
    await expect(
      q(
        `insert into fiscal_periods (org_id, fiscal_year_id, period_no, start_date, end_date) values ($1, $2, 13, '2027-01-01', '2027-01-31')`,
        [ids.org, ids.year],
      ),
    ).rejects.toMatchObject({ code: 'ERP05' });
    // Another organization may use the same dates.
    await q(
      `insert into fiscal_years (org_id, code, start_date, end_date) values ($1, 'FY2026', '2026-01-01', '2026-12-31')`,
      [ids.otherOrg],
    );
  });

  it('keeps the audit trail append-only', async () => {
    const { rows } = await q(
      `insert into audit_events (org_id, action, entity_type) values ($1, 'test.event', 'test') returning id`,
      [ids.org],
    );
    await expect(
      q(`update audit_events set action = 'x.y.z' where id = $1`, [rows[0]?.id]),
    ).rejects.toMatchObject({ code: 'ERP03' });
    await expect(q(`delete from audit_events where id = $1`, [rows[0]?.id])).rejects.toMatchObject({
      code: 'ERP03',
    });
    await expect(q(`truncate audit_events`)).rejects.toMatchObject({ code: 'ERP03' });
  });

  it('seeds the permission catalog', async () => {
    const { rows } = await q(`select count(*)::int as n from permissions`);
    // Phase 1 (21) + Phase 2 (9) + Phase 3 (15) + Phase 4 (11) + Phase 5 (7) + Phase 6 (12) + Phase 7 (2); must equal PERMISSIONS in permission-catalog.ts.
    expect(rows[0]?.n).toBe(77);
  });
});
