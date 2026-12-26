import { Controller } from '@nestjs/common';
import { ContractInput } from '../../../core/contract/contract-input.decorator.ts';
import { ContractRoute } from '../../../core/contract/contract-route.decorator.ts';
import type { OperationInput } from '../../../core/contract/contract-types.ts';
import { pageRequest } from '../../../core/http/pagination.ts';
import { CurrentAuth, type OrgAuthContext } from '../../../core/security/auth-context.ts';
import { InventoryQueryService } from '../application/inventory-query.service.ts';
import { StockAdjustmentsService } from '../application/stock-adjustments.service.ts';
import { StockCountsService } from '../application/stock-counts.service.ts';
import { OpeningStockImportService } from '../application/opening-stock-import.service.ts';
import { StockTransfersService } from '../application/stock-transfers.service.ts';

@Controller()
export class InventoryController {
  constructor(
    private readonly queries: InventoryQueryService,
    private readonly adjustments: StockAdjustmentsService,
    private readonly transfers: StockTransfersService,
    private readonly counts: StockCountsService,
    private readonly openingImport: OpeningStockImportService,
  ) {}

  @ContractRoute('importOpeningStock')
  importOpeningStock(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'importOpeningStock'>,
  ) {
    return this.openingImport.run(auth, input.body);
  }

  @ContractRoute('listInventoryItems')
  listInventoryItems(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'listInventoryItems'>,
  ) {
    return this.queries.items(auth, input.query);
  }

  @ContractRoute('listStockMovements')
  listStockMovements(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'listStockMovements'>,
  ) {
    return this.queries.movements(auth, input.query);
  }

  @ContractRoute('listExpiringLots')
  listExpiringLots(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'listExpiringLots'>,
  ) {
    return this.queries.expiring(auth, input.query);
  }

  @ContractRoute('listStockAdjustments')
  listStockAdjustments(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'listStockAdjustments'>,
  ) {
    return this.adjustments.list(auth, input.query, pageRequest(input.query));
  }

  @ContractRoute('getStockAdjustment')
  getStockAdjustment(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'getStockAdjustment'>,
  ) {
    return this.adjustments.get(auth, input.params.id);
  }

  @ContractRoute('createStockAdjustment')
  createStockAdjustment(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'createStockAdjustment'>,
  ) {
    return this.adjustments.create(auth, input.body);
  }

  @ContractRoute('updateStockAdjustment')
  updateStockAdjustment(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'updateStockAdjustment'>,
  ) {
    return this.adjustments.update(auth, input.params.id, input.body);
  }

  @ContractRoute('cancelStockAdjustment')
  cancelStockAdjustment(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'cancelStockAdjustment'>,
  ) {
    return this.adjustments.cancel(auth, input.params.id, input.body.version);
  }

  @ContractRoute('postStockAdjustment')
  postStockAdjustment(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'postStockAdjustment'>,
  ) {
    return this.adjustments.post(
      auth,
      input.params.id,
      input.body.version,
      input.headers['Idempotency-Key'],
    );
  }

  @ContractRoute('listStockTransfers')
  listStockTransfers(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'listStockTransfers'>,
  ) {
    return this.transfers.list(auth, input.query, pageRequest(input.query));
  }

  @ContractRoute('getStockTransfer')
  getStockTransfer(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'getStockTransfer'>,
  ) {
    return this.transfers.get(auth, input.params.id);
  }

  @ContractRoute('createStockTransfer')
  createStockTransfer(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'createStockTransfer'>,
  ) {
    return this.transfers.create(auth, input.body);
  }

  @ContractRoute('updateStockTransfer')
  updateStockTransfer(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'updateStockTransfer'>,
  ) {
    return this.transfers.update(auth, input.params.id, input.body);
  }

  @ContractRoute('cancelStockTransfer')
  cancelStockTransfer(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'cancelStockTransfer'>,
  ) {
    return this.transfers.cancel(auth, input.params.id, input.body.version);
  }

  @ContractRoute('dispatchStockTransfer')
  dispatchStockTransfer(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'dispatchStockTransfer'>,
  ) {
    return this.transfers.dispatch(
      auth,
      input.params.id,
      input.body.version,
      input.headers['Idempotency-Key'],
    );
  }

  @ContractRoute('receiveStockTransfer')
  receiveStockTransfer(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'receiveStockTransfer'>,
  ) {
    return this.transfers.receive(
      auth,
      input.params.id,
      input.body,
      input.headers['Idempotency-Key'],
    );
  }

  @ContractRoute('listStockCounts')
  listStockCounts(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'listStockCounts'>,
  ) {
    return this.counts.list(auth, input.query, pageRequest(input.query));
  }

  @ContractRoute('getStockCount')
  getStockCount(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'getStockCount'>,
  ) {
    return this.counts.get(auth, input.params.id);
  }

  @ContractRoute('createStockCount')
  createStockCount(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'createStockCount'>,
  ) {
    return this.counts.create(auth, input.body);
  }

  @ContractRoute('recordStockCount')
  recordStockCount(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'recordStockCount'>,
  ) {
    return this.counts.record(auth, input.params.id, {
      ...input.body,
      counts: input.body.counts.map((line) => ({
        ...line,
        countedQuantity: line.countedQuantity ?? null,
      })),
    });
  }

  @ContractRoute('refreshStockCount')
  refreshStockCount(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'refreshStockCount'>,
  ) {
    return this.counts.refresh(auth, input.params.id, input.body.version);
  }

  @ContractRoute('submitStockCount')
  submitStockCount(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'submitStockCount'>,
  ) {
    return this.counts.submit(auth, input.params.id, input.body.version);
  }

  @ContractRoute('cancelStockCount')
  cancelStockCount(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'cancelStockCount'>,
  ) {
    return this.counts.cancel(auth, input.params.id, input.body.version);
  }

  @ContractRoute('postStockCount')
  postStockCount(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'postStockCount'>,
  ) {
    return this.counts.post(
      auth,
      input.params.id,
      input.body.version,
      input.headers['Idempotency-Key'],
    );
  }
}
