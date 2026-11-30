import { Controller } from '@nestjs/common';
import { ContractInput } from '../../../core/contract/contract-input.decorator.ts';
import { ContractRoute } from '../../../core/contract/contract-route.decorator.ts';
import type { OperationInput as In } from '../../../core/contract/contract-types.ts';
import { pageRequest } from '../../../core/http/pagination.ts';
import { CurrentAuth, type OrgAuthContext } from '../../../core/security/auth-context.ts';
import { CommissionsService } from '../application/commissions.service.ts';

@Controller()
export class CommissionsController {
  constructor(private readonly commissions: CommissionsService) {}

  @ContractRoute('listCommissionRules')
  listRules(@CurrentAuth() auth: OrgAuthContext) {
    return this.commissions.listRules(auth);
  }
  @ContractRoute('createCommissionRule')
  createRule(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: In<'createCommissionRule'>,
  ) {
    return this.commissions.createRule(auth, input.body);
  }
  @ContractRoute('retireCommissionRule')
  retireRule(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: In<'retireCommissionRule'>,
  ) {
    return this.commissions.retireRule(auth, input.params.id, input.body.version);
  }
  @ContractRoute('listCommissionEvents')
  listEvents(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: In<'listCommissionEvents'>,
  ) {
    return this.commissions.listEvents(auth, input.query, pageRequest(input.query));
  }
  @ContractRoute('getCommissionBalances')
  balances(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: In<'getCommissionBalances'>,
  ) {
    const today = new Date().toISOString().slice(0, 10);
    return this.commissions.balances(
      auth,
      input.query.fromDate ?? `${today.slice(0, 4)}-01-01`,
      input.query.toDate ?? today,
    );
  }
}
