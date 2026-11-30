import { Controller, Injectable, Module, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import type { CloseCheck, CloseChecklist, TrialBalance } from '@erp/contracts';
import { ExactDecimal, toDecimalString } from '@erp/domain';
import { UnitOfWork } from '../../core/db/unit-of-work.ts';
import { ContractInput } from '../../core/contract/contract-input.decorator.ts';
import { ContractRoute } from '../../core/contract/contract-route.decorator.ts';
import type { OperationInput } from '../../core/contract/contract-types.ts';
import { AppError } from '../../core/errors/app-error.ts';
import { CurrentAuth, type OrgAuthContext } from '../../core/security/auth-context.ts';
import {
  AccountingModule,
  FinancialReportsService,
  LedgerQueryService,
} from '../accounting/public.ts';
import { InventoryEngine, InventoryModule } from '../inventory/public.ts';
import { PosModule, ShiftsService } from '../pos/public.ts';
import { TreasuryModule, TreasuryService } from '../treasury/public.ts';
import { pageRequest } from '../../core/http/pagination.ts';
import { DashboardService } from './application/dashboard.service.ts';
import { ReportTablesService } from './application/report-tables.service.ts';

const d = (v: string | number) => new ExactDecimal(v);

/**
 * Period-close checklist (spec §12.3): reads each module through its public surface. FAIL blocks
 * a clean close; WARN items need review (accountant decision) but do not block.
 */
@Injectable()
export class CloseChecklistService {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly ledger: LedgerQueryService,
    private readonly reports: FinancialReportsService,
    private readonly inventory: InventoryEngine,
    private readonly shifts: ShiftsService,
    private readonly treasury: TreasuryService,
  ) {}

  async checklist(auth: OrgAuthContext, periodId: string): Promise<CloseChecklist> {
    const orgId = auth.organizationId;
    const period = await this.reports.period(orgId, periodId);
    if (!period) throw AppError.notFound('Fiscal period');
    const minor = await this.reports.currencyMinorUnits(orgId);
    const fmt = (v: InstanceType<typeof ExactDecimal>) => toDecimalString(v, minor);
    const end = period.end_date;
    const checks: CloseCheck[] = [];
    const tb = await this.ledger.trialBalance(orgId, period.start_date, end, false);
    checks.push({
      code: 'TRIAL_BALANCE',
      label: 'Trial balance is balanced',
      status: tb.isBalanced ? 'PASS' : 'FAIL',
      detail: `Closing debit ${tb.totals.closingDebit} / credit ${tb.totals.closingCredit}.`,
    });
    for (const kind of ['AR', 'AP'] as const) {
      const r = await this.reports.controlReconciliation(orgId, kind, end);
      if (!r) continue;
      const diff = r.gl.minus(r.sub);
      checks.push({
        code: `${kind}_SUBLEDGER`,
        label: `${kind === 'AR' ? 'Receivables' : 'Payables'} control account agrees to open items`,
        // The subledger is current; a difference can be later activity, so it is a review item.
        status: diff.isZero() ? 'PASS' : 'WARN',
        detail: `GL ${fmt(r.gl)} vs open items ${fmt(r.sub)} (difference ${fmt(diff)}).`,
      });
    }
    const stock = d(await this.inventory.totalValue(this.uow.db, orgId));
    const inventoryGl = await this.reports.mappedBalance(orgId, 'INVENTORY', end);
    if (inventoryGl) {
      const diff = inventoryGl.minus(stock);
      checks.push({
        code: 'STOCK_TO_GL',
        label: 'Inventory valuation agrees to the inventory account',
        status: diff.isZero() ? 'PASS' : 'WARN',
        detail: `GL ${fmt(inventoryGl)} vs stock valuation ${fmt(stock)}.`,
      });
    }
    const grni = await this.reports.mappedBalance(orgId, 'GRNI', end);
    if (grni)
      checks.push({
        code: 'GRNI',
        label: 'Goods received not invoiced reviewed',
        status: grni.isZero() ? 'PASS' : 'WARN',
        detail: `GRNI balance ${fmt(grni.negated())}: review receipts awaiting supplier invoices.`,
      });
    for (const key of ['CARD_CLEARING', 'WALLET_CLEARING'] as const) {
      const bal = await this.reports.mappedBalance(orgId, key, end);
      if (bal)
        checks.push({
          code: key,
          label: `${key === 'CARD_CLEARING' ? 'Card' : 'Wallet'} clearing settled`,
          status: bal.isZero() ? 'PASS' : 'WARN',
          detail: `Unsettled balance ${fmt(bal)}.`,
        });
    }
    const open = await this.shifts.openShiftsUpTo(orgId, end);
    checks.push({
      code: 'POS_SHIFTS',
      label: 'Register shifts in the period are closed',
      status: open === 0 ? 'PASS' : 'FAIL',
      detail: open === 0 ? 'No open shifts.' : `${open} shift(s) still open.`,
    });
    const banks = await this.treasury.unreconciledBanks(orgId, end);
    checks.push({
      code: 'BANK_RECONCILIATION',
      label: 'Bank accounts reconciled through period end',
      status: banks.length ? 'WARN' : 'PASS',
      detail: banks.length ? `Not reconciled: ${banks.join(', ')}.` : 'All banks reconciled.',
    });
    return {
      periodId,
      startDate: period.start_date,
      endDate: end,
      checks,
      readyToClose: checks.every((c) => c.status !== 'FAIL'),
    };
  }
}

/** Read-only reports. Financial statements come from the posted GL via accounting/public.ts. */
@Controller()
export class ReportsController {
  constructor(
    private readonly ledger: LedgerQueryService,
    private readonly reports: FinancialReportsService,
    private readonly treasury: TreasuryService,
    private readonly close: CloseChecklistService,
    private readonly tables: ReportTablesService,
    private readonly dashboard: DashboardService,
  ) {}

  @ContractRoute('listReports')
  listReports(@CurrentAuth() auth: OrgAuthContext) {
    return this.tables.catalog(auth);
  }

  @ContractRoute('getReportTable')
  reportTable(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'getReportTable'>,
  ) {
    const { page: _p, pageSize: _s, ...query } = input.query;
    return this.tables.table(auth, input.params.reportId, query, pageRequest(input.query));
  }

  @ContractRoute('exportReportTable')
  async exportReport(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'exportReportTable'>,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<string> {
    const file = await this.tables.csv(auth, input.params.reportId, input.query);
    void reply.header('content-type', 'text/csv; charset=utf-8');
    void reply.header('content-disposition', `attachment; filename="${file.filename}"`);
    void reply.header('cache-control', 'no-store');
    return file.body;
  }

  @ContractRoute('getDashboard')
  getDashboard(@CurrentAuth() auth: OrgAuthContext) {
    return this.dashboard.get(auth);
  }

  @ContractRoute('getTrialBalance')
  getTrialBalance(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'getTrialBalance'>,
  ): Promise<TrialBalance> {
    const { fromDate, toDate, includeZero } = input.query;
    return this.ledger.trialBalance(auth.organizationId, fromDate, toDate, includeZero);
  }

  @ContractRoute('getGeneralLedger')
  generalLedger(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'getGeneralLedger'>,
  ) {
    return this.reports.generalLedger(auth.organizationId, input.query);
  }

  @ContractRoute('getPartyStatement')
  partyStatement(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'getPartyStatement'>,
  ) {
    return this.reports.partyStatement(auth.organizationId, input.query);
  }

  @ContractRoute('getAgingReport')
  aging(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'getAgingReport'>,
  ) {
    return this.reports.aging(auth.organizationId, input.query.kind, input.query.asOf);
  }

  @ContractRoute('getProfitAndLoss')
  profitAndLoss(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'getProfitAndLoss'>,
  ) {
    return this.reports.profitAndLoss(
      auth.organizationId,
      input.query.fromDate,
      input.query.toDate,
    );
  }

  @ContractRoute('getBalanceSheet')
  balanceSheet(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'getBalanceSheet'>,
  ) {
    return this.reports.balanceSheet(auth.organizationId, input.query.asOf);
  }

  @ContractRoute('getCashFlow')
  async cashFlow(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'getCashFlow'>,
  ) {
    const cash = await this.treasury.cashAccountIds(auth.organizationId);
    return this.reports.cashFlow(
      auth.organizationId,
      input.query.fromDate,
      input.query.toDate,
      cash,
    );
  }

  @ContractRoute('getTaxSummary')
  taxSummary(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'getTaxSummary'>,
  ) {
    return this.reports.taxSummary(auth.organizationId, input.query.fromDate, input.query.toDate);
  }

  @ContractRoute('getPeriodCloseChecklist')
  checklist(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'getPeriodCloseChecklist'>,
  ) {
    return this.close.checklist(auth, input.query.periodId);
  }
}

@Module({
  imports: [AccountingModule, InventoryModule, PosModule, TreasuryModule],
  controllers: [ReportsController],
  providers: [CloseChecklistService, ReportTablesService, DashboardService],
})
export class ReportsModule {}
