import { Controller } from '@nestjs/common';
import { purchaseOrders, goodsReceipts, purchaseInvoices, purchaseReturns } from '@erp/db';
import { ContractInput } from '../../../core/contract/contract-input.decorator.ts';
import { ContractRoute } from '../../../core/contract/contract-route.decorator.ts';
import type { OperationInput } from '../../../core/contract/contract-types.ts';
import { CurrentAuth, type OrgAuthContext } from '../../../core/security/auth-context.ts';
import { UnitOfWork } from '../../../core/db/unit-of-work.ts';
import { OrdersService } from '../application/orders.service.ts';
import { InvoicesService } from '../application/invoices.service.ts';
import { ReturnsService } from '../application/returns.service.ts';
import { ReceiptsService } from '../application/receipts.service.ts';
import { PurchasingRepository } from '../infrastructure/purchasing.repository.ts';
@Controller()
export class PurchasingController {
  constructor(
    private readonly orders: OrdersService,
    private readonly invoices: InvoicesService,
    private readonly returns: ReturnsService,
    private readonly receipts: ReceiptsService,
    private readonly repository: PurchasingRepository,
    private readonly uow: UnitOfWork,
  ) {}
  @ContractRoute('listPurchaseOrders')
  listPurchaseOrders(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'listPurchaseOrders'>,
  ) {
    return this.repository.list(this.uow.db, purchaseOrders, auth, input.query);
  }

  @ContractRoute('createPurchaseOrder')
  createPurchaseOrder(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'createPurchaseOrder'>,
  ) {
    return this.orders.save(auth, input.body);
  }

  @ContractRoute('getPurchaseOrder')
  getPurchaseOrder(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'getPurchaseOrder'>,
  ) {
    return this.orders.get(auth, input.params.id);
  }

  @ContractRoute('updatePurchaseOrder')
  updatePurchaseOrder(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'updatePurchaseOrder'>,
  ) {
    return this.orders.save(auth, input.body, input.params.id);
  }

  @ContractRoute('approvePurchaseOrder')
  approvePurchaseOrder(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'approvePurchaseOrder'>,
  ) {
    return this.orders.transition(auth, input.params.id, input.body.version, 'APPROVED');
  }

  @ContractRoute('closePurchaseOrder')
  closePurchaseOrder(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'closePurchaseOrder'>,
  ) {
    return this.orders.transition(auth, input.params.id, input.body.version, 'CLOSED');
  }

  @ContractRoute('cancelPurchaseOrder')
  cancelPurchaseOrder(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'cancelPurchaseOrder'>,
  ) {
    return this.orders.transition(auth, input.params.id, input.body.version, 'CANCELLED');
  }

  @ContractRoute('getNextPurchasingNumber')
  getNextPurchasingNumber(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'getNextPurchasingNumber'>,
  ) {
    return this.orders.nextNumber(auth, input.query.documentType, input.query.businessDate);
  }

  @ContractRoute('listGoodsReceipts')
  listGoodsReceipts(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'listGoodsReceipts'>,
  ) {
    return this.repository.list(this.uow.db, goodsReceipts, auth, input.query);
  }

  @ContractRoute('createGoodsReceipt')
  createGoodsReceipt(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'createGoodsReceipt'>,
  ) {
    return this.receipts.save(auth, input.body);
  }

  @ContractRoute('getGoodsReceipt')
  getGoodsReceipt(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'getGoodsReceipt'>,
  ) {
    return this.receipts.get(auth, input.params.id);
  }

  @ContractRoute('updateGoodsReceipt')
  updateGoodsReceipt(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'updateGoodsReceipt'>,
  ) {
    return this.receipts.save(auth, input.body, input.params.id);
  }

  @ContractRoute('cancelGoodsReceipt')
  cancelGoodsReceipt(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'cancelGoodsReceipt'>,
  ) {
    return this.receipts.cancel(auth, input.params.id, input.body.version);
  }

  @ContractRoute('postGoodsReceipt')
  postGoodsReceipt(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'postGoodsReceipt'>,
  ) {
    return this.receipts.post(
      auth,
      input.params.id,
      input.body.version,
      input.headers['Idempotency-Key'],
    );
  }

  @ContractRoute('listPurchaseInvoices')
  listPurchaseInvoices(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'listPurchaseInvoices'>,
  ) {
    return this.repository.list(this.uow.db, purchaseInvoices, auth, input.query);
  }

  @ContractRoute('createPurchaseInvoice')
  createPurchaseInvoice(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'createPurchaseInvoice'>,
  ) {
    return this.invoices.save(auth, input.body);
  }

  @ContractRoute('getPurchaseInvoice')
  getPurchaseInvoice(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'getPurchaseInvoice'>,
  ) {
    return this.invoices.get(auth, input.params.id);
  }

  @ContractRoute('updatePurchaseInvoice')
  updatePurchaseInvoice(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'updatePurchaseInvoice'>,
  ) {
    return this.invoices.save(auth, input.body, input.params.id);
  }

  @ContractRoute('cancelPurchaseInvoice')
  cancelPurchaseInvoice(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'cancelPurchaseInvoice'>,
  ) {
    return this.invoices.cancel(auth, input.params.id, input.body.version);
  }

  @ContractRoute('postPurchaseInvoice')
  postPurchaseInvoice(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'postPurchaseInvoice'>,
  ) {
    return this.invoices.post(
      auth,
      input.params.id,
      input.body.version,
      input.headers['Idempotency-Key'],
    );
  }

  @ContractRoute('listPurchaseReturns')
  listPurchaseReturns(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'listPurchaseReturns'>,
  ) {
    return this.repository.list(this.uow.db, purchaseReturns, auth, input.query);
  }

  @ContractRoute('createPurchaseReturn')
  createPurchaseReturn(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'createPurchaseReturn'>,
  ) {
    return this.returns.save(auth, input.body);
  }

  @ContractRoute('getPurchaseReturn')
  getPurchaseReturn(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'getPurchaseReturn'>,
  ) {
    return this.returns.get(auth, input.params.id);
  }

  @ContractRoute('updatePurchaseReturn')
  updatePurchaseReturn(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'updatePurchaseReturn'>,
  ) {
    return this.returns.save(auth, input.body, input.params.id);
  }

  @ContractRoute('cancelPurchaseReturn')
  cancelPurchaseReturn(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'cancelPurchaseReturn'>,
  ) {
    return this.returns.cancel(auth, input.params.id, input.body.version);
  }

  @ContractRoute('postPurchaseReturn')
  postPurchaseReturn(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'postPurchaseReturn'>,
  ) {
    return this.returns.post(
      auth,
      input.params.id,
      input.body.version,
      input.headers['Idempotency-Key'],
    );
  }

  @ContractRoute('listUninvoicedReceiptLines')
  listUninvoicedReceiptLines(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'listUninvoicedReceiptLines'>,
  ) {
    return this.receipts.uninvoiced(auth, input.query.vendorId);
  }
}
