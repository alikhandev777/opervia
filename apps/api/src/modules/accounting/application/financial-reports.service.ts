import { Injectable } from '@nestjs/common';
import type {
  AgingReport,
  AgingRow,
  BalanceSheet,
  CashFlow,
  CashFlowLine,
  GeneralLedger,
  LedgerLine,
  PartyStatement,
  ProfitAndLoss,
  StatementSection,
  TaxSummary,
} from '@erp/contracts';
import type { TransactionContext } from '@erp/db';
import { ExactDecimal, toDecimalString } from '@erp/domain';
import { UnitOfWork } from '../../../core/db/unit-of-work.ts';
import { AppError } from '../../../core/errors/app-error.ts';
import { TenantSettingsService } from '../../../core/tenancy/tenant-settings.service.ts';
import {
  FinancialReportsRepository,
  type AccountNetRow,
  type LedgerLineRow,
} from '../infrastructure/financial-reports.repository.ts';
import { MappingsRepository } from '../infrastructure/mappings.repository.ts';

type D = InstanceType<typeof ExactDecimal>;
const d = (v: string | number) => new ExactDecimal(v);
const ZERO = d(0);
const sum = (values: D[]) => values.reduce((s, v) => s.plus(v), ZERO);
export const YEAR_CLOSE_SOURCE = 'fiscal_year_close';

function daysBetween(from: string, to: string) {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

/** Cash-flow classification of journal sources (direct method, spec §12.3). */
function cashCategory(
  source: string | null,
  event: string | null,
  hasEquity: boolean,
): { category: CashFlowLine['category']; label: string } {
  if (source === 'sales_invoice' || source === 'sales_return')
    return { category: 'OPERATING', label: 'Customer sales and refunds at sale' };
  if (source === 'payment' && event?.startsWith('CUSTOMER'))
    return { category: 'OPERATING', label: 'Customer receipts and refunds' };
  if (source === 'payment' && event?.startsWith('VENDOR'))
    return { category: 'OPERATING', label: 'Supplier payments and refunds' };
  if (source === 'fund_transfer')
    return { category: 'OPERATING', label: 'Bank charges and merchant fees' };
  if (source === 'pos_shift' || source === 'cash_drawer_event')
    return { category: 'OPERATING', label: 'Cash drawer adjustments' };
  if (source === 'bank_statement_line')
    return { category: 'OPERATING', label: 'Bank fees and interest' };
  if (hasEquity) return { category: 'FINANCING', label: 'Owner contributions and drawings' };
  return { category: 'OPERATING', label: 'Other receipts and payments' };
}

/**
 * Financial statements and ledgers from posted GL only (spec §12.3/§14). Cash accounts for the
 * cash flow come from treasury through the reports module (this module never reads treasury).
 */
@Injectable()
export class FinancialReportsService {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly repo: FinancialReportsRepository,
    private readonly mappings: MappingsRepository,
    private readonly tenant: TenantSettingsService,
  ) {}

  private async fmt(orgId: string) {
    const settings = await this.tenant.get(this.uow.db, orgId);
    return (v: D | string) =>
      toDecimalString(typeof v === 'string' ? d(v) : v, settings.currencyMinorUnits);
  }

  private range(fromDate: string, toDate: string) {
    if (fromDate > toDate)
      throw AppError.unprocessable('INVALID_DATE_RANGE', 'fromDate must not be after toDate.');
  }

  private lines(rows: LedgerLineRow[], opening: D, sign: 1 | -1, fmt: (v: D) => string) {
    let running = opening;
    return rows.map((r): LedgerLine => {
      running = running.plus(d(r.debit).minus(r.credit).times(sign));
      return {
        journalLineId: r.journal_line_id,
        journalEntryId: r.journal_entry_id,
        entryNumber: r.entry_number,
        businessDate: r.business_date,
        description: r.description,
        sourceType: r.source_type,
        sourceId: r.source_id,
        partyName: r.party_name,
        debit: fmt(d(r.debit)),
        credit: fmt(d(r.credit)),
        balance: fmt(running),
      };
    });
  }

  /** Statement of one GL account (also used for financial account statements). */
  async accountLedger(
    orgId: string,
    accountId: string,
    fromDate: string,
    toDate: string,
    f: { partyId?: string | null; branchId?: string | null } = {},
  ) {
    this.range(fromDate, toDate);
    const fmt = await this.fmt(orgId);
    const db = this.uow.db;
    const account = await this.repo.account(db, orgId, accountId);
    if (!account) throw AppError.notFound('Account');
    const opening = d(await this.repo.openingNet(db, orgId, [accountId], fromDate, f));
    const rows = await this.repo.ledgerLines(db, orgId, accountId, fromDate, toDate, f);
    const lines = this.lines(rows, opening, 1, fmt);
    const totalDebit = sum(rows.map((r) => d(r.debit)));
    const totalCredit = sum(rows.map((r) => d(r.credit)));
    return {
      account,
      openingBalance: fmt(opening),
      totalDebit: fmt(totalDebit),
      totalCredit: fmt(totalCredit),
      closingBalance: fmt(opening.plus(totalDebit).minus(totalCredit)),
      lines,
    };
  }

  async generalLedger(
    orgId: string,
    q: {
      accountId: string;
      fromDate: string;
      toDate: string;
      partyId?: string | undefined;
      branchId?: string | undefined;
    },
  ): Promise<GeneralLedger> {
    const r = await this.accountLedger(orgId, q.accountId, q.fromDate, q.toDate, {
      partyId: q.partyId ?? null,
      branchId: q.branchId ?? null,
    });
    return {
      accountId: r.account.id,
      accountCode: r.account.code,
      accountName: r.account.name,
      fromDate: q.fromDate,
      toDate: q.toDate,
      openingBalance: r.openingBalance,
      totalDebit: r.totalDebit,
      totalCredit: r.totalCredit,
      closingBalance: r.closingBalance,
      lines: r.lines,
    };
  }

  /** GL balance including asOf (lines dated on or before asOf). */
  async balanceAsOf(
    db: TransactionContext | undefined,
    orgId: string,
    accountId: string,
    asOf: string,
  ) {
    const next = new Date(`${asOf}T00:00:00Z`);
    next.setUTCDate(next.getUTCDate() + 1);
    return d(
      await this.repo.openingNet(
        db ?? this.uow.db,
        orgId,
        [accountId],
        next.toISOString().slice(0, 10),
      ),
    );
  }

  async partyStatement(
    orgId: string,
    q: { partyId: string; kind: 'AR' | 'AP'; fromDate: string; toDate: string },
  ): Promise<PartyStatement> {
    this.range(q.fromDate, q.toDate);
    const fmt = await this.fmt(orgId);
    const db = this.uow.db;
    const party = await this.repo.party(db, orgId, q.partyId);
    if (!party) throw AppError.notFound('Party');
    const mapping = await this.mappings.get(
      db,
      orgId,
      q.kind === 'AR' ? 'ACCOUNTS_RECEIVABLE' : 'ACCOUNTS_PAYABLE',
    );
    if (!mapping) throw AppError.unprocessable('MAPPING_MISSING', 'Control account is not mapped.');
    const sign = q.kind === 'AR' ? 1 : -1;
    const opening = d(
      await this.repo.openingNet(db, orgId, [mapping.accountId], q.fromDate, {
        partyId: q.partyId,
      }),
    ).times(sign);
    const rows = await this.repo.ledgerLines(db, orgId, mapping.accountId, q.fromDate, q.toDate, {
      partyId: q.partyId,
    });
    const lines = this.lines(rows, opening, sign, fmt);
    const items = await this.repo.outstanding(db, orgId, q.kind, q.toDate, q.partyId);
    return {
      partyId: party.id,
      partyCode: party.code,
      partyName: party.name,
      kind: q.kind,
      fromDate: q.fromDate,
      toDate: q.toDate,
      openingBalance: fmt(opening),
      closingBalance: lines.at(-1)?.balance ?? fmt(opening),
      lines,
      openItems: items.map((i) => ({
        id: i.id,
        documentNumber: i.document_number,
        documentDate: i.document_date,
        dueDate: i.due_date,
        originalAmount: fmt(i.original_amount),
        outstandingAmount: fmt(i.outstanding),
        daysOverdue: Math.max(0, daysBetween(i.due_date, q.toDate)),
      })),
      subledgerOutstanding: fmt(sum(items.map((i) => d(i.outstanding)))),
    };
  }

  async aging(orgId: string, kind: 'AR' | 'AP', asOf: string): Promise<AgingReport> {
    const fmt = await this.fmt(orgId);
    const rows = await this.repo.outstanding(this.uow.db, orgId, kind, asOf);
    type B = { current: D; d30: D; d60: D; d90: D; over: D; credit: D };
    const empty = (): B => ({
      current: ZERO,
      d30: ZERO,
      d60: ZERO,
      d90: ZERO,
      over: ZERO,
      credit: ZERO,
    });
    const byParty = new Map<string, { code: string; name: string; b: B }>();
    const totals = empty();
    for (const r of rows) {
      const entry = byParty.get(r.party_id) ?? {
        code: r.party_code,
        name: r.party_name,
        b: empty(),
      };
      const amount = d(r.outstanding);
      const late = daysBetween(r.due_date, asOf);
      const key: keyof B = amount.lt(0)
        ? 'credit'
        : late <= 0
          ? 'current'
          : late <= 30
            ? 'd30'
            : late <= 60
              ? 'd60'
              : late <= 90
                ? 'd90'
                : 'over';
      entry.b[key] = entry.b[key].plus(amount);
      totals[key] = totals[key].plus(amount);
      byParty.set(r.party_id, entry);
    }
    const present = (b: B) => ({
      current: fmt(b.current),
      days1to30: fmt(b.d30),
      days31to60: fmt(b.d60),
      days61to90: fmt(b.d90),
      over90: fmt(b.over),
      credit: fmt(b.credit),
      total: fmt(sum(Object.values(b))),
    });
    return {
      kind,
      asOf,
      rows: [...byParty.entries()].map(([partyId, p]): AgingRow => ({
        partyId,
        partyCode: p.code,
        partyName: p.name,
        ...present(p.b),
      })),
      totals: present(totals),
    };
  }

  private section(
    key: string,
    label: string,
    rows: AccountNetRow[],
    sign: 1 | -1,
    fmt: (v: D) => string,
  ): StatementSection & { raw: D } {
    const accounts = rows
      .map((r) => ({ r, amount: d(r.net).times(sign) }))
      .filter((x) => !x.amount.isZero());
    const raw = sum(accounts.map((x) => x.amount));
    return {
      key,
      label,
      accounts: accounts.map(({ r, amount }) => ({
        accountId: r.account_id,
        code: r.code,
        name: r.name,
        amount: fmt(amount),
      })),
      total: fmt(raw),
      raw,
    };
  }

  async profitAndLoss(orgId: string, fromDate: string, toDate: string): Promise<ProfitAndLoss> {
    this.range(fromDate, toDate);
    const fmt = await this.fmt(orgId);
    // Year-end closing entries move results to retained earnings; P&L shows the operating result.
    const nets = await this.repo.accountNets(this.uow.db, orgId, fromDate, toDate, {
      excludeSourceType: YEAR_CLOSE_SOURCE,
    });
    const isCos = (r: AccountNetRow) => r.root_code === '5' || r.subtype === 'COST_OF_SALES';
    const revenue = this.section(
      'REVENUE',
      'Revenue (net of returns)',
      nets.filter((r) => r.account_type === 'REVENUE'),
      -1,
      fmt,
    );
    const cos = this.section(
      'COST_OF_SALES',
      'Cost of sales',
      nets.filter((r) => r.account_type === 'EXPENSE' && isCos(r)),
      1,
      fmt,
    );
    const expenses = this.section(
      'OPERATING_EXPENSES',
      'Operating expenses',
      nets.filter((r) => r.account_type === 'EXPENSE' && !isCos(r)),
      1,
      fmt,
    );
    const gross = revenue.raw.minus(cos.raw);
    const strip = ({ raw: _raw, ...s }: StatementSection & { raw: D }): StatementSection => s;
    return {
      fromDate,
      toDate,
      revenue: strip(revenue),
      costOfSales: strip(cos),
      grossProfit: fmt(gross),
      expenses: strip(expenses),
      netProfit: fmt(gross.minus(expenses.raw)),
    };
  }

  async balanceSheet(orgId: string, asOf: string): Promise<BalanceSheet> {
    const fmt = await this.fmt(orgId);
    const nets = await this.repo.accountNets(this.uow.db, orgId, null, asOf);
    const of = (t: string) => nets.filter((r) => r.account_type === t);
    const assets = this.section('ASSETS', 'Assets', of('ASSET'), 1, fmt);
    const liabilities = this.section('LIABILITIES', 'Liabilities', of('LIABILITY'), -1, fmt);
    const equity = this.section('EQUITY', 'Equity', of('EQUITY'), -1, fmt);
    const earnings = sum(
      nets
        .filter((r) => r.account_type === 'REVENUE' || r.account_type === 'EXPENSE')
        .map((r) => d(r.net)),
    ).negated();
    const right = liabilities.raw.plus(equity.raw).plus(earnings);
    const strip = ({ raw: _raw, ...s }: StatementSection & { raw: D }): StatementSection => s;
    return {
      asOf,
      assets: strip(assets),
      liabilities: strip(liabilities),
      equity: strip(equity),
      currentEarnings: fmt(earnings),
      totalLiabilitiesAndEquity: fmt(right),
      isBalanced: assets.raw.eq(right),
    };
  }

  async cashFlow(
    orgId: string,
    fromDate: string,
    toDate: string,
    cashAccountIds: string[],
  ): Promise<CashFlow> {
    this.range(fromDate, toDate);
    const fmt = await this.fmt(orgId);
    const db = this.uow.db;
    const opening = d(await this.repo.openingNet(db, orgId, cashAccountIds, fromDate));
    const next = new Date(`${toDate}T00:00:00Z`);
    next.setUTCDate(next.getUTCDate() + 1);
    const closing = d(
      await this.repo.openingNet(db, orgId, cashAccountIds, next.toISOString().slice(0, 10)),
    );
    const groups = new Map<
      string,
      { category: CashFlowLine['category']; label: string; in: D; out: D }
    >();
    for (const e of await this.repo.cashEntries(db, orgId, cashAccountIds, fromDate, toDate)) {
      const c = cashCategory(e.source_type, e.source_event, e.has_equity);
      const g = groups.get(c.label) ?? { ...c, in: ZERO, out: ZERO };
      const net = d(e.cash_net);
      if (net.gt(0)) g.in = g.in.plus(net);
      else g.out = g.out.plus(net.negated());
      groups.set(c.label, g);
    }
    const lines = [...groups.values()]
      .sort((a, b) => a.category.localeCompare(b.category) || a.label.localeCompare(b.label))
      .map((g) => ({
        category: g.category,
        label: g.label,
        inflow: fmt(g.in),
        outflow: fmt(g.out),
        net: fmt(g.in.minus(g.out)),
      }));
    const netChange = sum([...groups.values()].map((g) => g.in.minus(g.out)));
    return {
      fromDate,
      toDate,
      openingCash: fmt(opening),
      lines,
      netChange: fmt(netChange),
      closingCash: fmt(closing),
      reconciles: opening.plus(netChange).eq(closing),
    };
  }

  async taxSummary(orgId: string, fromDate: string, toDate: string): Promise<TaxSummary> {
    this.range(fromDate, toDate);
    const fmt = await this.fmt(orgId);
    const db = this.uow.db;
    const summary = async (key: string, sign: 1 | -1) => {
      const m = await this.mappings.get(db, orgId, key);
      if (!m) throw AppError.unprocessable('MAPPING_MISSING', `Account mapping ${key} is missing.`);
      const account = (await this.repo.account(db, orgId, m.accountId))!;
      const rows = await this.repo.ledgerLines(db, orgId, m.accountId, fromDate, toDate);
      const debit = sum(rows.map((r) => d(r.debit)));
      const credit = sum(rows.map((r) => d(r.credit)));
      const net = debit.minus(credit).times(sign);
      return {
        raw: net,
        value: {
          accountId: account.id,
          accountCode: account.code,
          accountName: account.name,
          debit: fmt(debit),
          credit: fmt(credit),
          net: fmt(net),
        },
      };
    };
    const output = await summary('OUTPUT_TAX', -1);
    const input = await summary('INPUT_TAX', 1);
    return {
      fromDate,
      toDate,
      outputTax: output.value,
      inputTax: input.value,
      netPayable: fmt(output.raw.minus(input.raw)),
    };
  }

  /** Control account GL balance vs open-item subledger (AR/AP), for the close checklist. */
  async controlReconciliation(orgId: string, kind: 'AR' | 'AP', asOf: string) {
    const db = this.uow.db;
    const m = await this.mappings.get(
      db,
      orgId,
      kind === 'AR' ? 'ACCOUNTS_RECEIVABLE' : 'ACCOUNTS_PAYABLE',
    );
    if (!m) return null;
    const gl = (await this.balanceAsOf(undefined, orgId, m.accountId, asOf)).times(
      kind === 'AR' ? 1 : -1,
    );
    const sub = d(await this.repo.subledgerTotal(db, orgId, kind, asOf));
    return { gl, sub };
  }

  async mappedBalance(orgId: string, key: string, asOf: string) {
    const m = await this.mappings.get(this.uow.db, orgId, key);
    return m ? this.balanceAsOf(undefined, orgId, m.accountId, asOf) : null;
  }

  async period(orgId: string, id: string) {
    return this.repo.period(this.uow.db, orgId, id);
  }

  async currencyMinorUnits(orgId: string) {
    return (await this.tenant.get(this.uow.db, orgId)).currencyMinorUnits;
  }
}
