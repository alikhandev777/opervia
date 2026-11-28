/**
 * Phase 1 accounting kernel exit criteria (spec §18): balanced manual journal and reversal;
 * unbalanced and closed-period postings rejected; trial balance correct; idempotent and
 * concurrency-safe posting. Real HTTP stack + PostgreSQL.
 */
import { journalEntries, outboxEvents } from '@erp/db';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { matchesComponent, startTestApp, type TestApp } from './helpers/test-app.ts';
import { ApiSession, idem, ownerSession, provisionTenant, type Tenant } from './helpers/session.ts';

type Json = Record<string, any>;
let t: TestApp;
let org: Tenant;
let owner: ApiSession;
let accountant: ApiSession;
const acct: Record<string, Json> = {};

const line = (code: string, debit: string, credit: string) => ({
  accountId: acct[code]!.id,
  debit,
  credit,
});

async function draft(
  session: ApiSession,
  lines: Json[],
  businessDate = '2026-03-10',
  kind = 'MANUAL',
) {
  const res = await session.post<Json>('/journal-entries', {
    businessDate,
    description: `Test ${businessDate}`,
    kind,
    lines,
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body;
}

async function postEntry(session: ApiSession, entry: Json, headers = idem()) {
  return session.post<Json>(
    `/journal-entries/${entry.id}/post`,
    { version: entry.version },
    headers,
  );
}

async function periodFor(date: string) {
  const years = (await owner.get<Json>('/fiscal-years')).body.items as Json[];
  return years
    .flatMap((y) => y.periods)
    .find((p: Json) => p.startDate <= date && date <= p.endDate) as Json;
}

async function trialBalance(fromDate: string, toDate: string) {
  const res = await owner.get<Json>(`/reports/trial-balance?fromDate=${fromDate}&toDate=${toDate}`);
  expect(res.status).toBe(200);
  expect(matchesComponent('TrialBalance', res.body).ok).toBe(true);
  return res.body;
}

const row = (tb: Json, code: string) => tb.rows.find((r: Json) => r.accountCode === code);

beforeAll(async () => {
  t = await startTestApp();
  org = await provisionTenant(t.app, 'ACCT');
  owner = await ownerSession(t.app, org);
  const accounts = (await owner.get<Json>('/accounts?pageSize=200')).body.items as Json[];
  for (const a of accounts) acct[a.code] = a;
  const roles = (await owner.get<Json>('/roles')).body.items as Json[];
  await owner.post('/users', {
    email: 'accountant@acct.test',
    displayName: 'Accountant',
    initialPassword: 'accountant-password-1',
    roleAssignments: [{ roleId: roles.find((r) => r.code === 'accountant')!.id, branchId: null }],
  });
  accountant = new ApiSession(t.app);
  await accountant.login('accountant@acct.test', 'accountant-password-1');
});
afterAll(async () => {
  await t?.close();
});

describe('provisioned accounting kernel', () => {
  it('has a chart of accounts, posting key mappings and twelve open periods', async () => {
    expect(acct['1000']).toMatchObject({ name: 'Cash on hand', isPosting: true, isControl: false });
    expect(acct['1100']).toMatchObject({ isControl: true });
    expect(acct['1']).toMatchObject({ isPosting: false });
    const mappings = (await owner.get<Json>('/account-mappings')).body.items as Json[];
    expect(mappings.find((m) => m.key === 'CASH_ON_HAND')).toMatchObject({ accountCode: '1000' });
    expect(mappings.every((m) => m.accountId)).toBe(true);
    const years = (await owner.get<Json>('/fiscal-years')).body.items;
    expect(years[0].periods).toHaveLength(12);
    expect(years[0].periods.every((p: Json) => p.status === 'OPEN')).toBe(true);
  });
});

describe('posting', () => {
  it('posts a balanced opening journal with a number, audit and outbox event', async () => {
    const entry = await draft(
      owner,
      [line('1000', '1000.00', '0'), line('1010', '4000', '0'), line('3900', '0', '5000')],
      '2026-01-02',
      'OPENING',
    );
    expect(entry).toMatchObject({
      status: 'DRAFT',
      isBalanced: true,
      totalDebit: '5000.00',
      entryNumber: null,
    });
    const res = await postEntry(owner, entry);
    expect(res.status).toBe(200);
    expect(matchesComponent('JournalEntry', res.body).ok).toBe(true);
    expect(res.body).toMatchObject({
      status: 'POSTED',
      kind: 'OPENING',
      totalDebit: '5000.00',
      totalCredit: '5000.00',
    });
    expect(res.body.entryNumber).toMatch(/^JV-FY2026-\d{6}$/);
    const audit = await owner.get<Json>(
      `/audit-events?entityType=journal_entry&entityId=${entry.id}`,
    );
    expect(audit.body.items.map((e: Json) => e.action)).toContain('journal.posted');
    const outbox = await t
      .database!.db.select()
      .from(outboxEvents)
      .where(eq(outboxEvents.aggregateId, entry.id));
    expect(outbox.map((o) => o.eventType)).toEqual(['accounting.journal_posted']);
  });

  it('rejects an unbalanced journal and leaves it as a draft', async () => {
    const entry = await draft(owner, [line('1000', '100', '0'), line('3000', '0', '90')]);
    expect(entry.isBalanced).toBe(false);
    const res = await postEntry(owner, entry);
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('UNBALANCED_JOURNAL');
    expect((await owner.get<Json>(`/journal-entries/${entry.id}`)).body.status).toBe('DRAFT');
  });

  it('rejects single-line, header, control and over-precise lines', async () => {
    const single = await postEntry(owner, await draft(owner, [line('1000', '1', '0')]));
    expect(single.body.code).toBe('UNBALANCED_JOURNAL');
    const header = await postEntry(
      owner,
      await draft(owner, [line('1', '1', '0'), line('3000', '0', '1')]),
    );
    expect(header.body.code).toBe('ACCOUNT_NOT_POSTABLE');
    const control = await postEntry(
      owner,
      await draft(owner, [line('1100', '1', '0'), line('3000', '0', '1')]),
    );
    expect(control.body.code).toBe('CONTROL_ACCOUNT_RESTRICTED');
    const precise = await owner.post<Json>('/journal-entries', {
      businessDate: '2026-03-10',
      description: 'precision',
      lines: [line('1000', '10.125', '0'), line('3000', '0', '10.125')],
    });
    expect(precise.status).toBe(422);
    expect(precise.body.code).toBe('INVALID_JOURNAL_LINES');
    expect(precise.body.fieldErrors[0]).toMatchObject({
      field: 'body.lines.0',
      code: 'AMOUNT_PRECISION_EXCEEDED',
    });
    const twoSided = await owner.post<Json>('/journal-entries', {
      businessDate: '2026-03-10',
      description: 'two sides',
      lines: [line('1000', '5', '5')],
    });
    expect(twoSided.body.fieldErrors[0].code).toBe('ONE_SIDE_REQUIRED');
  });

  it('rejects dates without a fiscal period', async () => {
    const res = await postEntry(
      owner,
      await draft(owner, [line('1000', '1', '0'), line('3000', '0', '1')], '2031-01-01'),
    );
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('PERIOD_NOT_FOUND');
  });

  it('enforces closed and soft-closed periods, and reopening', async () => {
    const period = await periodFor('2026-04-15');
    const soft = await owner.post<Json>(`/fiscal-periods/${period.id}/close`, {
      targetStatus: 'SOFT_CLOSED',
      reason: 'April review',
      version: period.version,
    });
    expect(soft.body.status).toBe('SOFT_CLOSED');

    const byAccountant = await postEntry(
      accountant,
      await draft(accountant, [line('1000', '7', '0'), line('3000', '0', '7')], '2026-04-15'),
    );
    expect(byAccountant.status).toBe(422);
    expect(byAccountant.body.code).toBe('PERIOD_CLOSED');
    const byOwner = await postEntry(
      owner,
      await draft(owner, [line('1000', '7', '0'), line('3000', '0', '7')], '2026-04-15'),
    );
    expect(byOwner.status).toBe(200);

    const closed = await owner.post<Json>(`/fiscal-periods/${period.id}/close`, {
      targetStatus: 'CLOSED',
      reason: 'April final',
      version: soft.body.version,
    });
    expect(closed.body.status).toBe('CLOSED');
    const blocked = await postEntry(
      owner,
      await draft(owner, [line('1000', '7', '0'), line('3000', '0', '7')], '2026-04-20'),
    );
    expect(blocked.body.code).toBe('PERIOD_CLOSED');
    const again = await owner.post<Json>(`/fiscal-periods/${period.id}/close`, {
      targetStatus: 'CLOSED',
      reason: 'again',
      version: closed.body.version,
    });
    expect(again.body.code).toBe('INVALID_STATE');

    const denied = await accountant.post<Json>(`/fiscal-periods/${period.id}/reopen`, {
      reason: 'nope',
      version: closed.body.version,
    });
    expect(denied.body.code).toBe('PERMISSION_DENIED');
    const reopened = await owner.post<Json>(`/fiscal-periods/${period.id}/reopen`, {
      reason: 'Late invoice',
      version: closed.body.version,
    });
    expect(reopened.body.status).toBe('OPEN');
    const audit = await owner.get<Json>(
      `/audit-events?entityType=fiscal_period&entityId=${period.id}`,
    );
    expect(audit.body.items.map((e: Json) => [e.action, e.reason])).toEqual([
      ['fiscal_period.reopened', 'Late invoice'],
      ['fiscal_period.closed', 'April final'],
      ['fiscal_period.closed', 'April review'],
    ]);
  });

  it('keeps posted entries immutable through the API', async () => {
    const posted = (
      await postEntry(owner, await draft(owner, [line('1000', '3', '0'), line('3000', '0', '3')]))
    ).body;
    const patch = await owner.patch<Json>(`/journal-entries/${posted.id}`, {
      description: 'changed',
      version: posted.version,
    });
    expect(patch.body.code).toBe('INVALID_STATE');
    const cancel = await owner.post<Json>(`/journal-entries/${posted.id}/cancel`, {
      version: posted.version,
    });
    expect(cancel.body.code).toBe('INVALID_STATE');
  });

  it('edits and cancels drafts with optimistic versions', async () => {
    const entry = await draft(owner, [line('1000', '1', '0')]);
    const updated = await owner.patch<Json>(`/journal-entries/${entry.id}`, {
      lines: [line('1000', '2', '0'), line('3000', '0', '2')],
      version: entry.version,
    });
    expect(updated.body).toMatchObject({
      isBalanced: true,
      totalDebit: '2.00',
      version: entry.version + 1,
    });
    const stale = await owner.patch<Json>(`/journal-entries/${entry.id}`, {
      description: 'x',
      version: entry.version,
    });
    expect(stale.body.code).toBe('STALE_VERSION');
    const cancelled = await owner.post<Json>(`/journal-entries/${entry.id}/cancel`, {
      version: updated.body.version,
    });
    expect(cancelled.body.status).toBe('CANCELLED');
    expect((await postEntry(owner, cancelled.body)).body.code).toBe('INVALID_STATE');
  });
});

describe('reversal', () => {
  it('reverses a posted entry once, keeps history and nets to zero', async () => {
    const original = (
      await postEntry(
        owner,
        await draft(owner, [line('6200', '250', '0'), line('1010', '0', '250')], '2026-05-20'),
      )
    ).body;
    const reversal = await owner.post<Json>(
      `/journal-entries/${original.id}/reverse`,
      { businessDate: '2026-06-02', reason: 'Charged twice' },
      idem(),
    );
    expect(reversal.status).toBe(201);
    expect(reversal.body).toMatchObject({
      kind: 'REVERSAL',
      status: 'POSTED',
      reversalOfEntryId: original.id,
      businessDate: '2026-06-02',
    });
    expect(reversal.body.lines.map((l: Json) => [l.accountCode, l.debit, l.credit])).toEqual([
      ['6200', '0.00', '250.00'],
      ['1010', '250.00', '0.00'],
    ]);
    expect((await owner.get<Json>(`/journal-entries/${original.id}`)).body.reversedByEntryId).toBe(
      reversal.body.id,
    );

    // History is reproducible: May still shows the charge, June shows the reversal, the total nets out.
    expect(row(await trialBalance('2026-05-01', '2026-05-31'), '6200')).toMatchObject({
      periodDebit: '250.00',
      closingDebit: '250.00',
    });
    const june = await trialBalance('2026-06-01', '2026-06-30');
    expect(row(june, '6200')).toMatchObject({
      openingDebit: '250.00',
      periodCredit: '250.00',
      closingDebit: '0.00',
      closingCredit: '0.00',
    });

    const twice = await owner.post<Json>(
      `/journal-entries/${original.id}/reverse`,
      { businessDate: '2026-06-03', reason: 'again' },
      idem(),
    );
    expect(twice.body.code).toBe('ALREADY_REVERSED');
    const ofReversal = await owner.post<Json>(
      `/journal-entries/${reversal.body.id}/reverse`,
      { businessDate: '2026-06-03', reason: 'undo' },
      idem(),
    );
    expect(ofReversal.body.code).toBe('CANNOT_REVERSE_REVERSAL');
  });

  it('rejects reversal dates before the original or in closed periods', async () => {
    const original = (
      await postEntry(
        owner,
        await draft(owner, [line('6000', '10', '0'), line('1000', '0', '10')], '2026-07-10'),
      )
    ).body;
    const early = await owner.post<Json>(
      `/journal-entries/${original.id}/reverse`,
      { businessDate: '2026-07-01', reason: 'too early' },
      idem(),
    );
    expect(early.body.code).toBe('REVERSAL_DATE_BEFORE_ORIGINAL');
    const july = await periodFor('2026-07-10');
    await owner.post(`/fiscal-periods/${july.id}/close`, {
      targetStatus: 'CLOSED',
      reason: 'July done',
      version: july.version,
    });
    const closed = await owner.post<Json>(
      `/journal-entries/${original.id}/reverse`,
      { businessDate: '2026-07-20', reason: 'closed' },
      idem(),
    );
    expect(closed.body.code).toBe('PERIOD_CLOSED');
    const nextMonth = await owner.post<Json>(
      `/journal-entries/${original.id}/reverse`,
      { businessDate: '2026-08-01', reason: 'correct in August' },
      idem(),
    );
    expect(nextMonth.status).toBe(201);
  });
});

describe('idempotency', () => {
  it('replays the stored result for the same key and payload, posting exactly once', async () => {
    const entry = await draft(owner, [line('1000', '11', '0'), line('3000', '0', '11')]);
    const key = idem();
    const first = await postEntry(owner, entry, key);
    const second = await postEntry(owner, entry, key);
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(second.body).toEqual(first.body);
    const changed = await owner.post<Json>(
      `/journal-entries/${entry.id}/post`,
      { version: entry.version + 1 },
      key,
    );
    expect(changed.status).toBe(409);
    expect(changed.body.code).toBe('IDEMPOTENCY_CONFLICT');
  });

  it('requires the Idempotency-Key header on posting commands', async () => {
    const entry = await draft(owner, [line('1000', '1', '0'), line('3000', '0', '1')]);
    const res = await owner.post<Json>(`/journal-entries/${entry.id}/post`, {
      version: entry.version,
    });
    expect(res.status).toBe(400);
    expect(res.body.fieldErrors[0].field).toBe('header.Idempotency-Key');
  });

  it('does not let another user replay someone else’s key', async () => {
    const entry = await draft(owner, [line('1000', '4', '0'), line('3000', '0', '4')]);
    const key = idem();
    expect((await postEntry(owner, entry, key)).status).toBe(200);
    const other = await accountant.post<Json>(
      `/journal-entries/${entry.id}/post`,
      { version: entry.version },
      key,
    );
    expect(other.body.code).toBe('IDEMPOTENCY_CONFLICT');
  });
});

describe('concurrency', () => {
  it('posts a draft exactly once when two different commands race', async () => {
    const entry = await draft(owner, [line('1000', '9', '0'), line('3000', '0', '9')]);
    const results = await Promise.all([
      postEntry(owner, entry),
      postEntry(owner, entry),
      postEntry(owner, entry),
    ]);
    const statuses = results.map((r) => r.status).sort();
    expect(statuses).toEqual([200, 409, 409]);
    expect(
      results
        .filter((r) => r.status === 409)
        .every((r) => ['INVALID_STATE', 'STALE_VERSION'].includes(r.body.code)),
    ).toBe(true);
    const rows = await t
      .database!.db.select()
      .from(journalEntries)
      .where(and(eq(journalEntries.id, entry.id), eq(journalEntries.status, 'POSTED')));
    expect(rows).toHaveLength(1);
  });

  it('never posts into a period closed by a concurrent transaction', async () => {
    const period = await periodFor('2026-09-15');
    const entries = await Promise.all(
      Array.from({ length: 5 }, () =>
        draft(owner, [line('1000', '2', '0'), line('3000', '0', '2')], '2026-09-15'),
      ),
    );
    const [closeResult, ...postResults] = await Promise.all([
      owner.post<Json>(`/fiscal-periods/${period.id}/close`, {
        targetStatus: 'CLOSED',
        reason: 'race test',
        version: period.version,
      }),
      ...entries.map((e) => postEntry(owner, e)),
    ]);
    expect(closeResult!.status).toBe(200);
    for (const r of postResults) {
      expect([200, 422]).toContain(r.status);
      if (r.status === 422) expect(r.body.code).toBe('PERIOD_CLOSED');
    }
    // Every committed posting committed before the close (it held the period lock): after the race
    // no further posting is possible, and the database never holds a posting made after closing.
    const late = await postEntry(
      owner,
      await draft(owner, [line('1000', '2', '0'), line('3000', '0', '2')], '2026-09-16'),
    );
    expect(late.body.code).toBe('PERIOD_CLOSED');
  });
});

describe('trial balance', () => {
  it('balances, matches posted activity and excludes drafts and cancelled entries', async () => {
    const tb = await trialBalance('2026-01-01', '2026-12-31');
    expect(tb.isBalanced).toBe(true);
    expect(tb.totals.periodDebit).toBe(tb.totals.periodCredit);
    expect(tb.totals.closingDebit).toBe(tb.totals.closingCredit);
    expect(tb.currency).toBe('PKR');
    // Opening entry: cash 1000 + bank 4000 against opening equity 5000 (other cash movements are
    // balanced against equity 3000 in these tests).
    expect(row(tb, '3900')).toMatchObject({ periodCredit: '5000.00', closingCredit: '5000.00' });
    const zeros = await trialBalance('2026-01-01', '2026-12-31');
    const withZero = (
      await owner.get<Json>(
        '/reports/trial-balance?fromDate=2026-01-01&toDate=2026-12-31&includeZero=true',
      )
    ).body;
    expect(withZero.rows.length).toBeGreaterThan(zeros.rows.length);
  });

  it('rejects inverted date ranges', async () => {
    const res = await owner.get<Json>(
      '/reports/trial-balance?fromDate=2026-02-01&toDate=2026-01-01',
    );
    expect(res.body.code).toBe('INVALID_DATE_RANGE');
  });
});

describe('chart of accounts, mappings, fiscal years and settings', () => {
  it('validates account hierarchy and uniqueness', async () => {
    const created = await owner.post<Json>('/accounts', {
      code: '1015',
      name: 'Petty cash',
      accountType: 'ASSET',
      isPosting: true,
      parentId: acct['1']!.id,
    });
    expect(created.status).toBe(201);
    expect(created.body.normalBalance).toBe('DEBIT');
    expect(
      (
        await owner.post<Json>('/accounts', {
          code: '1015',
          name: 'Dup',
          accountType: 'ASSET',
          isPosting: true,
        })
      ).body.code,
    ).toBe('DUPLICATE_CODE');
    const postingParent = await owner.post<Json>('/accounts', {
      code: '1016',
      name: 'X',
      accountType: 'ASSET',
      isPosting: true,
      parentId: acct['1000']!.id,
    });
    expect(postingParent.body.code).toBe('INVALID_PARENT');
    const wrongType = await owner.post<Json>('/accounts', {
      code: '1017',
      name: 'X',
      accountType: 'EXPENSE',
      isPosting: true,
      parentId: acct['1']!.id,
    });
    expect(wrongType.body.code).toBe('INVALID_PARENT');
    const header = await owner.post<Json>('/accounts', {
      code: '1-A',
      name: 'Sub header',
      accountType: 'ASSET',
      isPosting: false,
      parentId: acct['1']!.id,
    });
    const cycle = await owner.patch<Json>(`/accounts/${acct['1']!.id}`, {
      parentId: header.body.id,
      version: acct['1']!.version,
    });
    expect(cycle.body.code).toBe('INVALID_PARENT');
  });

  it('protects mapped accounts and validates mapping types', async () => {
    const cash = (await owner.get<Json>(`/accounts/${acct['1000']!.id}`)).body;
    const deactivate = await owner.patch<Json>(`/accounts/${cash.id}`, {
      status: 'INACTIVE',
      version: cash.version,
    });
    expect(deactivate.body.code).toBe('ACCOUNT_MAPPED');
    const wrongType = await owner.put<Json>('/account-mappings/CASH_ON_HAND', {
      accountId: acct['4000']!.id,
    });
    expect(wrongType.body.code).toBe('MAPPING_ACCOUNT_INVALID');
    const unknownKey = await owner.put<Json>('/account-mappings/NOT_A_KEY', {
      accountId: acct['1000']!.id,
    });
    expect(unknownKey.status).toBe(404);
    const remap = await owner.put<Json>('/account-mappings/CASH_ON_HAND', {
      accountId: acct['1010']!.id,
    });
    expect(remap.body).toMatchObject({ key: 'CASH_ON_HAND', accountCode: '1010' });
  });

  it('creates fiscal years without overlap', async () => {
    const next = await owner.post<Json>('/fiscal-years', {
      code: 'FY2027',
      startDate: '2027-01-01',
    });
    expect(next.status).toBe(201);
    expect(next.body.periods.map((p: Json) => p.endDate)).toContain('2027-02-28');
    expect(
      (await owner.post<Json>('/fiscal-years', { code: 'FY2027B', startDate: '2027-06-01' })).body
        .code,
    ).toBe('FISCAL_YEAR_OVERLAP');
    expect(
      (await owner.post<Json>('/fiscal-years', { code: 'FY2028', startDate: '2028-01-15' })).body
        .code,
    ).toBe('INVALID_FISCAL_YEAR_START');
  });

  it('locks currency precision after the first posting', async () => {
    const orgRow = (await owner.get<Json>('/organization')).body;
    const res = await owner.patch<Json>('/organization', {
      settings: { currencyMinorUnits: 3 },
      version: orgRow.version,
    });
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('SETTINGS_LOCKED_AFTER_POSTING');
  });

  it('lists journals with filters and pagination', async () => {
    const posted = await owner.get<Json>('/journal-entries?status=POSTED&pageSize=2');
    expect(posted.body.items).toHaveLength(2);
    expect(posted.body.total).toBeGreaterThan(2);
    expect(posted.body.items.every((e: Json) => e.status === 'POSTED')).toBe(true);
    const opening = await owner.get<Json>('/journal-entries?kind=OPENING');
    expect(opening.body.items).toHaveLength(1);
    const search = await owner.get<Json>(`/journal-entries?q=${opening.body.items[0].entryNumber}`);
    expect(search.body.items.map((e: Json) => e.id)).toEqual([opening.body.items[0].id]);
  });
});
