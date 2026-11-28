import { Injectable } from '@nestjs/common';
import type { TrialBalance, TrialBalanceRow } from '@erp/contracts';
import { ExactDecimal, toDecimalString } from '@erp/domain';
import { UnitOfWork } from '../../../core/db/unit-of-work.ts';
import { AppError } from '../../../core/errors/app-error.ts';
import { TenantSettingsService } from '../../../core/tenancy/tenant-settings.service.ts';
import { LedgerRepository } from '../infrastructure/ledger.repository.ts';

type Amounts = Omit<TrialBalanceRow, 'accountId' | 'accountCode' | 'accountName' | 'accountType'>;
const ZERO = new ExactDecimal(0);

/** Read-only ledger queries exposed to the reports module through accounting/public.ts. */
@Injectable()
export class LedgerQueryService {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly ledger: LedgerRepository,
    private readonly tenant: TenantSettingsService,
  ) {}

  async trialBalance(
    orgId: string,
    fromDate: string,
    toDate: string,
    includeZero: boolean,
  ): Promise<TrialBalance> {
    if (fromDate > toDate) {
      throw AppError.unprocessable('INVALID_DATE_RANGE', 'fromDate must not be after toDate.');
    }
    const settings = await this.tenant.get(this.uow.db, orgId);
    const fmt = (d: InstanceType<typeof ExactDecimal>) =>
      toDecimalString(d, settings.currencyMinorUnits);
    const sides = (net: InstanceType<typeof ExactDecimal>) => ({
      debit: net.greaterThan(0) ? net : ZERO,
      credit: net.lessThan(0) ? net.negated() : ZERO,
    });

    const totals = { od: ZERO, oc: ZERO, pd: ZERO, pc: ZERO, cd: ZERO, cc: ZERO };
    const rows: TrialBalanceRow[] = [];
    for (const r of await this.ledger.balances(this.uow.db, orgId, fromDate, toDate)) {
      const opening = new ExactDecimal(r.opening_net);
      const periodDebit = new ExactDecimal(r.period_debit);
      const periodCredit = new ExactDecimal(r.period_credit);
      const closing = opening.plus(periodDebit).minus(periodCredit);
      if (!includeZero && opening.isZero() && periodDebit.isZero() && periodCredit.isZero())
        continue;
      const o = sides(opening);
      const c = sides(closing);
      totals.od = totals.od.plus(o.debit);
      totals.oc = totals.oc.plus(o.credit);
      totals.pd = totals.pd.plus(periodDebit);
      totals.pc = totals.pc.plus(periodCredit);
      totals.cd = totals.cd.plus(c.debit);
      totals.cc = totals.cc.plus(c.credit);
      rows.push({
        accountId: r.account_id,
        accountCode: r.code,
        accountName: r.name,
        accountType: r.account_type as TrialBalanceRow['accountType'],
        openingDebit: fmt(o.debit),
        openingCredit: fmt(o.credit),
        periodDebit: fmt(periodDebit),
        periodCredit: fmt(periodCredit),
        closingDebit: fmt(c.debit),
        closingCredit: fmt(c.credit),
      });
    }
    const totalAmounts: Amounts = {
      openingDebit: fmt(totals.od),
      openingCredit: fmt(totals.oc),
      periodDebit: fmt(totals.pd),
      periodCredit: fmt(totals.pc),
      closingDebit: fmt(totals.cd),
      closingCredit: fmt(totals.cc),
    };
    return {
      fromDate,
      toDate,
      currency: settings.baseCurrency,
      generatedAt: new Date().toISOString(),
      rows,
      totals: totalAmounts,
      isBalanced:
        totals.od.equals(totals.oc) && totals.pd.equals(totals.pc) && totals.cd.equals(totals.cc),
    };
  }
}
