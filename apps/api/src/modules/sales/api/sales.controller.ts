import { Controller } from '@nestjs/common';
import { ContractInput } from '../../../core/contract/contract-input.decorator.ts';
import { ContractRoute } from '../../../core/contract/contract-route.decorator.ts';
import type { OperationInput } from '../../../core/contract/contract-types.ts';
import { pageRequest } from '../../../core/http/pagination.ts';
import { CurrentAuth, type OrgAuthContext } from '../../../core/security/auth-context.ts';
import { BackOfficeSalesService } from '../application/back-office-sales.service.ts';
import { SalesReturnsService } from '../application/sales-returns.service.ts';
import { SalesReadService } from '../application/sales-read.service.ts';
@Controller()
export class SalesController {
  constructor(
    private readonly read: SalesReadService,
    private readonly sales: BackOfficeSalesService,
    private readonly returns: SalesReturnsService,
  ) {}
  @ContractRoute('listSalesInvoices')
  list(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'listSalesInvoices'>,
  ) {
    return this.read.list(auth, input.query, pageRequest(input.query));
  }
  @ContractRoute('getSalesInvoice')
  get(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'getSalesInvoice'>,
  ) {
    return this.read.invoice(auth, input.params.id);
  }
  @ContractRoute('listSalesReturns')
  listReturns(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'listSalesReturns'>,
  ) {
    return this.read.listReturns(auth, input.query, pageRequest(input.query));
  }
  @ContractRoute('getSalesReturn')
  getReturn(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'getSalesReturn'>,
  ) {
    return this.read.salesReturn(auth, input.params.id);
  }
  @ContractRoute('createSalesReturn')
  createReturn(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'createSalesReturn'>,
  ) {
    return this.returns.create(auth, input.body, input.headers['Idempotency-Key']);
  }
  @ContractRoute('voidSalesInvoice')
  voidInvoice(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'voidSalesInvoice'>,
  ) {
    return this.returns.voidInvoice(
      auth,
      input.params.id,
      input.body,
      input.headers['Idempotency-Key'],
    );
  }
  @ContractRoute('listSalespeople')
  salespeople(@CurrentAuth() auth: OrgAuthContext) {
    return this.read.salespeople(auth);
  }
  @ContractRoute('createSalesInvoice')
  create(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'createSalesInvoice'>,
  ) {
    return this.sales.create(auth, input.body, input.headers['Idempotency-Key']);
  }
}
