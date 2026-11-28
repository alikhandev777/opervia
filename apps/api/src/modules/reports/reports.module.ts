import { Controller, Module } from '@nestjs/common';
import type { TrialBalance } from '@erp/contracts';
import { ContractInput } from '../../core/contract/contract-input.decorator.ts';
import { ContractRoute } from '../../core/contract/contract-route.decorator.ts';
import type { OperationInput } from '../../core/contract/contract-types.ts';
import { CurrentAuth, type OrgAuthContext } from '../../core/security/auth-context.ts';
import { AccountingModule, LedgerQueryService } from '../accounting/public.ts';

/** Read-only reports. Financial statements come from the posted GL via accounting/public.ts. */
@Controller()
export class ReportsController {
  constructor(private readonly ledger: LedgerQueryService) {}

  @ContractRoute('getTrialBalance')
  getTrialBalance(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'getTrialBalance'>,
  ): Promise<TrialBalance> {
    const { fromDate, toDate, includeZero } = input.query;
    return this.ledger.trialBalance(auth.organizationId, fromDate, toDate, includeZero);
  }
}

@Module({ imports: [AccountingModule], controllers: [ReportsController] })
export class ReportsModule {}
