import { Controller } from '@nestjs/common';
import { ContractInput } from '../../../core/contract/contract-input.decorator.ts';
import { ContractRoute } from '../../../core/contract/contract-route.decorator.ts';
import type { OperationInput } from '../../../core/contract/contract-types.ts';
import { pageRequest } from '../../../core/http/pagination.ts';
import { CurrentAuth, type OrgAuthContext } from '../../../core/security/auth-context.ts';
import { CheckoutService } from '../application/checkout.service.ts';
import { HeldCartsService } from '../application/held-carts.service.ts';
import { QuotesService } from '../application/quotes.service.ts';
import { ShiftsService } from '../application/shifts.service.ts';

@Controller()
export class PosController {
  constructor(
    private readonly shifts: ShiftsService,
    private readonly carts: HeldCartsService,
    private readonly quotes: QuotesService,
    private readonly checkoutService: CheckoutService,
  ) {}

  @ContractRoute('listPosShifts')
  list(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'listPosShifts'>,
  ) {
    return this.shifts.list(auth, input.query, pageRequest(input.query));
  }

  @ContractRoute('getPosShift')
  get(@CurrentAuth() auth: OrgAuthContext, @ContractInput() input: OperationInput<'getPosShift'>) {
    return this.shifts.get(auth, input.params.id);
  }

  @ContractRoute('openPosShift')
  open(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'openPosShift'>,
  ) {
    return this.shifts.open(auth, input.body);
  }

  @ContractRoute('closePosShift')
  close(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'closePosShift'>,
  ) {
    return this.shifts.close(auth, input.params.id, input.body, input.headers['Idempotency-Key']);
  }

  @ContractRoute('recordCashEvent')
  cash(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'recordCashEvent'>,
  ) {
    return this.shifts.cashEvent(
      auth,
      input.params.id,
      input.body,
      input.headers['Idempotency-Key'],
    );
  }

  @ContractRoute('quotePosCart')
  quote(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'quotePosCart'>,
  ) {
    return this.quotes.quote(auth, input.body);
  }

  @ContractRoute('finalizePosCheckout')
  checkout(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'finalizePosCheckout'>,
  ) {
    return this.checkoutService.checkout(auth, input.body, input.headers['Idempotency-Key']);
  }

  @ContractRoute('listHeldCarts')
  listCarts(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'listHeldCarts'>,
  ) {
    return this.carts.list(auth, input.query.registerId, input.query.warehouseId);
  }

  @ContractRoute('holdCart')
  hold(@CurrentAuth() auth: OrgAuthContext, @ContractInput() input: OperationInput<'holdCart'>) {
    return this.carts.hold(auth, input.body);
  }

  @ContractRoute('deleteHeldCart')
  delete(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'deleteHeldCart'>,
  ) {
    return this.carts.delete(auth, input.params.id, input.query.expectedRevision);
  }
}
