import { Injectable } from '@nestjs/common';
import type { SaveStockTransferRequest, StockTransfer, StockTransferList } from '@erp/contracts';
import type { Database, TransactionContext } from '@erp/db';
import { ExactDecimal } from '@erp/domain';
import { UnitOfWork } from '../../../core/db/unit-of-work.ts';
import { AppError } from '../../../core/errors/app-error.ts';
import type { PageRequest } from '../../../core/http/pagination.ts';
import { AuditService } from '../../../core/platform/audit.service.ts';
import { IdempotencyService } from '../../../core/platform/idempotency.service.ts';
import { NumberingService } from '../../../core/platform/numbering.service.ts';
import type { OrgAuthContext } from '../../../core/security/auth-context.ts';
import { TenantSettingsService } from '../../../core/tenancy/tenant-settings.service.ts';
import { PostingService } from '../../accounting/public.ts';
import { InventoryRepository } from '../infrastructure/inventory.repository.ts';
import { StockDocumentsRepository } from '../infrastructure/stock-documents.repository.ts';
import { InventoryContext, qtyText, yearKey } from './inventory-context.ts';
import { InventoryEngine } from './inventory-engine.service.ts';

type Db = Database | TransactionContext;
const D = (v: string | number) => new ExactDecimal(v);

/**
 * Warehouse transfers (spec §9.1): dispatch issues from the source at weighted average and holds
 * the value on the allocations (in transit); receive adds the same lots and value at the
 * destination. Same legal entity: no revenue/COGS. When the warehouses belong to different
 * branches a dimensions-only journal moves the inventory value between branches.
 */
@Injectable()
export class StockTransfersService {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly idempotency: IdempotencyService,
    private readonly documents: StockDocumentsRepository,
    private readonly inventory: InventoryRepository,
    private readonly context: InventoryContext,
    private readonly engine: InventoryEngine,
    private readonly posting: PostingService,
    private readonly numbering: NumberingService,
    private readonly tenant: TenantSettingsService,
    private readonly audit: AuditService,
  ) {}

  private async scoped(
    db: Db,
    auth: OrgAuthContext,
    doc: { fromWarehouseId: string; toWarehouseId: string },
  ) {
    const [from, to] = await Promise.all([
      this.inventory.warehouse(db, auth.organizationId, doc.fromWarehouseId),
      this.inventory.warehouse(db, auth.organizationId, doc.toWarehouseId),
    ]);
    if (!from || !to) throw AppError.notFound('Stock transfer');
    if (auth.branchId && from.branchId !== auth.branchId && to.branchId !== auth.branchId)
      throw AppError.notFound('Stock transfer');
    return { from, to };
  }

  private async present(db: Db, auth: OrgAuthContext, id: string): Promise<StockTransfer> {
    const found = await this.documents.getTransfer(db, auth.organizationId, id);
    if (!found) throw AppError.notFound('Stock transfer');
    await this.scoped(db, auth, found.doc);
    const labels = await this.context.labels(
      db,
      auth.organizationId,
      found.lines.map((l) => l.variantId),
      found.lines.map((l) => l.lotId),
    );
    const { doc } = found;
    return {
      id: doc.id,
      documentNumber: doc.documentNumber,
      fromWarehouseId: doc.fromWarehouseId,
      toWarehouseId: doc.toWarehouseId,
      businessDate: doc.businessDate,
      status: doc.status as StockTransfer['status'],
      notes: doc.notes,
      lines: found.lines.map((l) => ({
        id: l.id,
        lineNo: l.lineNo,
        variantId: l.variantId,
        sku: labels.sku(l.variantId),
        productName: labels.productName(l.variantId),
        quantity: qtyText(l.quantity),
        lotId: l.lotId,
        lotNumber: labels.lotNumber(l.lotId),
      })),
      dispatchedAt: doc.dispatchedAt ? doc.dispatchedAt.toISOString() : null,
      receivedDate: doc.receivedDate,
      createdAt: doc.createdAt.toISOString(),
      version: doc.version,
    };
  }

  async list(
    auth: OrgAuthContext,
    filters: { status?: string; warehouseId?: string },
    page: PageRequest,
  ): Promise<StockTransferList> {
    const { rows, total } = await this.documents.listTransfers(
      this.uow.db,
      auth.organizationId,
      { ...filters, branchId: auth.branchId },
      page,
    );
    return {
      items: rows.map(({ doc, lineCount }) => ({
        id: doc.id,
        documentNumber: doc.documentNumber,
        fromWarehouseId: doc.fromWarehouseId,
        toWarehouseId: doc.toWarehouseId,
        businessDate: doc.businessDate,
        status: doc.status as StockTransfer['status'],
        lineCount: Number(lineCount),
      })),
      ...page,
      total,
    };
  }

  get(auth: OrgAuthContext, id: string) {
    return this.present(this.uow.db, auth, id);
  }

  private async validate(
    tx: TransactionContext,
    auth: OrgAuthContext,
    input: SaveStockTransferRequest,
  ) {
    if (input.fromWarehouseId === input.toWarehouseId) {
      throw AppError.unprocessable(
        'SAME_WAREHOUSE',
        'Choose different source and destination warehouses.',
      );
    }
    await this.context.warehouse(tx, auth, input.fromWarehouseId);
    const to = await this.inventory.warehouse(tx, auth.organizationId, input.toWarehouseId);
    if (!to || to.status !== 'ACTIVE')
      throw AppError.unprocessable(
        'WAREHOUSE_NOT_FOUND',
        'The destination warehouse is not active.',
      );
    const items = await this.context.stockItems(
      tx,
      auth.organizationId,
      input.lines.map((l) => l.variantId),
    );
    const lots = await this.inventory.lotsByIds(
      tx,
      auth.organizationId,
      input.lines.map((l) => l.lotId).filter((l): l is string => Boolean(l)),
    );
    return input.lines.map((line, i) => {
      const item = items.get(line.variantId)!;
      if (D(line.quantity).lte(0))
        throw AppError.unprocessable(
          'INVALID_QUANTITY',
          `Line ${i + 1}: quantity must be positive.`,
        );
      if (line.lotId) {
        const lot = lots.get(line.lotId);
        if (!lot || lot.variantId !== line.variantId)
          throw AppError.unprocessable(
            'LOT_NOT_FOUND',
            `Line ${i + 1}: the lot does not belong to ${item.sku}.`,
          );
      }
      if (!item.trackLots && line.lotId)
        throw AppError.unprocessable(
          'LOT_NOT_TRACKED',
          `Line ${i + 1}: ${item.sku} is not lot-tracked.`,
        );
      return {
        variantId: line.variantId,
        quantity: D(line.quantity).toFixed(6),
        lotId: line.lotId ?? null,
      };
    });
  }

  create(auth: OrgAuthContext, input: SaveStockTransferRequest): Promise<StockTransfer> {
    return this.uow.run(async (tx) => {
      const lines = await this.validate(tx, auth, input);
      const doc = await this.documents.insertTransfer(
        tx,
        {
          orgId: auth.organizationId,
          fromWarehouseId: input.fromWarehouseId,
          toWarehouseId: input.toWarehouseId,
          businessDate: input.businessDate,
          notes: input.notes?.trim() || null,
          createdBy: auth.userId,
        },
        lines,
      );
      await this.audit.record(tx, {
        orgId: auth.organizationId,
        actorUserId: auth.userId,
        action: 'stock_transfer.created',
        entityType: 'stock_transfer',
        entityId: doc.id,
        correlationId: auth.requestId ?? null,
        after: { from: input.fromWarehouseId, to: input.toWarehouseId, lines: lines.length },
      });
      return this.present(tx, auth, doc.id);
    });
  }

  update(
    auth: OrgAuthContext,
    id: string,
    input: SaveStockTransferRequest,
  ): Promise<StockTransfer> {
    if (!input.version)
      return Promise.reject(
        AppError.validation([
          { field: 'body.version', code: 'required', message: 'Version is required' },
        ]),
      );
    return this.uow.run(async (tx) => {
      const found = await this.documents.getTransfer(tx, auth.organizationId, id, true);
      if (!found) throw AppError.notFound('Stock transfer');
      await this.context.warehouse(tx, auth, found.doc.fromWarehouseId);
      if (found.doc.status !== 'DRAFT')
        throw AppError.conflict('INVALID_STATE', 'Only draft transfers can be changed.');
      const lines = await this.validate(tx, auth, input);
      const row = await this.documents.updateTransfer(
        tx,
        auth.organizationId,
        id,
        input.version as number,
        {
          fromWarehouseId: input.fromWarehouseId,
          toWarehouseId: input.toWarehouseId,
          businessDate: input.businessDate,
          notes: input.notes?.trim() || null,
        },
      );
      if (!row) throw AppError.staleVersion();
      await this.documents.replaceTransferLines(tx, auth.organizationId, id, lines);
      return this.present(tx, auth, id);
    });
  }

  cancel(auth: OrgAuthContext, id: string, version: number): Promise<StockTransfer> {
    return this.uow.run(async (tx) => {
      const found = await this.documents.getTransfer(tx, auth.organizationId, id, true);
      if (!found) throw AppError.notFound('Stock transfer');
      await this.context.warehouse(tx, auth, found.doc.fromWarehouseId, false);
      if (found.doc.status !== 'DRAFT')
        throw AppError.conflict('INVALID_STATE', 'Only draft transfers can be cancelled.');
      if (
        !(await this.documents.updateTransfer(tx, auth.organizationId, id, version, {
          status: 'CANCELLED',
        }))
      )
        throw AppError.staleVersion();
      return this.present(tx, auth, id);
    });
  }

  dispatch(
    auth: OrgAuthContext,
    id: string,
    version: number,
    idempotencyKey: string,
  ): Promise<StockTransfer> {
    return this.idempotency.execute(
      {
        orgId: auth.organizationId,
        operationId: 'dispatchStockTransfer',
        key: idempotencyKey,
        actorUserId: auth.userId,
        request: { id, version },
      },
      async (tx) => {
        const orgId = auth.organizationId;
        const found = await this.documents.getTransfer(tx, orgId, id, true);
        if (!found) throw AppError.notFound('Stock transfer');
        const { doc } = found;
        await this.context.warehouse(tx, auth, doc.fromWarehouseId);
        if (doc.status !== 'DRAFT')
          throw AppError.conflict('INVALID_STATE', `The transfer is ${doc.status}.`);
        if (doc.version !== version) throw AppError.staleVersion();
        await this.posting.assertPostingDate(tx, orgId, doc.businessDate, auth);
        const settings = await this.tenant.get(tx, orgId, true);
        const items = await this.context.stockItems(
          tx,
          orgId,
          found.lines.map((l) => l.variantId),
        );
        const documentNumber = await this.numbering.next(tx, {
          orgId,
          documentType: 'STOCK_TRANSFER',
          prefix: 'TRF',
          periodKey: yearKey(doc.businessDate),
        });
        const ordered = [...found.lines].sort((a, b) =>
          a.variantId < b.variantId ? -1 : a.variantId > b.variantId ? 1 : a.lineNo - b.lineNo,
        );
        const allocations: Parameters<StockDocumentsRepository['insertTransferAllocations']>[1] =
          [];
        for (const line of ordered) {
          const item = items.get(line.variantId)!;
          const result = await this.engine.issue(tx, orgId, {
            sourceType: 'stock_transfer',
            sourceId: id,
            sourceLineId: line.id,
            documentNumber,
            businessDate: doc.businessDate,
            userId: auth.userId,
            warehouseId: doc.fromWarehouseId,
            variantId: line.variantId,
            movementType: 'TRANSFER_OUT',
            quantity: D(line.quantity),
            lot: item.trackLots ? (line.lotId ?? 'FEFO') : null,
            minorUnits: settings.currencyMinorUnits,
            rounding: settings.roundingMode,
          });
          result.allocations.forEach((a, i) =>
            allocations.push({
              orgId,
              transferLineId: line.id,
              allocationIndex: i,
              lotId: a.lotId,
              quantity: a.quantity.toFixed(6),
              value: a.value.toFixed(6),
            }),
          );
        }
        await this.documents.insertTransferAllocations(tx, allocations);
        if (
          !(await this.documents.updateTransfer(tx, orgId, id, version, {
            status: 'DISPATCHED',
            documentNumber,
            dispatchedAt: new Date(),
            dispatchedBy: auth.userId,
          }))
        ) {
          throw AppError.staleVersion();
        }
        await this.audit.record(tx, {
          orgId,
          actorUserId: auth.userId,
          action: 'stock_transfer.dispatched',
          entityType: 'stock_transfer',
          entityId: id,
          correlationId: auth.requestId ?? null,
          after: { documentNumber },
        });
        return this.present(tx, auth, id);
      },
    );
  }

  receive(
    auth: OrgAuthContext,
    id: string,
    input: { version: number; receivedDate: string },
    idempotencyKey: string,
  ): Promise<StockTransfer> {
    return this.idempotency.execute(
      {
        orgId: auth.organizationId,
        operationId: 'receiveStockTransfer',
        key: idempotencyKey,
        actorUserId: auth.userId,
        request: { id, ...input },
      },
      async (tx) => {
        const orgId = auth.organizationId;
        const found = await this.documents.getTransfer(tx, orgId, id, true);
        if (!found) throw AppError.notFound('Stock transfer');
        const { doc } = found;
        const to = await this.context.warehouse(tx, auth, doc.toWarehouseId);
        const from = await this.inventory.warehouse(tx, orgId, doc.fromWarehouseId);
        if (doc.status !== 'DISPATCHED')
          throw AppError.conflict('INVALID_STATE', `The transfer is ${doc.status}.`);
        if (doc.version !== input.version) throw AppError.staleVersion();
        if (input.receivedDate < doc.businessDate) {
          throw AppError.unprocessable(
            'INVALID_DATE',
            'The receipt date cannot precede the dispatch date.',
          );
        }
        await this.posting.assertPostingDate(tx, orgId, input.receivedDate, auth);
        const lineVariant = new Map(found.lines.map((l) => [l.id, l.variantId]));
        const ordered = [...found.allocations].sort((a, b) => {
          const va = lineVariant.get(a.transferLineId)!;
          const vb = lineVariant.get(b.transferLineId)!;
          return va < vb ? -1 : va > vb ? 1 : a.allocationIndex - b.allocationIndex;
        });
        let total = D(0);
        for (const a of ordered) {
          await this.engine.receive(tx, orgId, {
            sourceType: 'stock_transfer',
            sourceId: id,
            sourceLineId: a.transferLineId,
            allocationIndex: a.allocationIndex,
            documentNumber: doc.documentNumber as string,
            businessDate: input.receivedDate,
            userId: auth.userId,
            warehouseId: doc.toWarehouseId,
            variantId: lineVariant.get(a.transferLineId)!,
            lotId: a.lotId,
            movementType: 'TRANSFER_IN',
            quantity: D(a.quantity),
            value: D(a.value),
          });
          total = total.plus(a.value);
        }
        let journalEntryId: string | null = null;
        if (from && from.branchId !== to.branchId && !total.isZero()) {
          const journal = await this.posting.postSystem(
            tx,
            orgId,
            {
              businessDate: input.receivedDate,
              description: `${doc.documentNumber} transfer between branches`,
              branchId: to.branchId,
              sourceType: 'stock_transfer',
              sourceId: id,
              sourceEvent: 'RECEIVED',
              lines: [
                { mappingKey: 'INVENTORY', amount: total, branchId: to.branchId },
                { mappingKey: 'INVENTORY', amount: total.negated(), branchId: from.branchId },
              ],
            },
            auth,
          );
          journalEntryId = journal.entry.id;
        }
        if (
          !(await this.documents.updateTransfer(tx, orgId, id, input.version, {
            status: 'RECEIVED',
            receivedDate: input.receivedDate,
            receivedBy: auth.userId,
            journalEntryId,
          }))
        ) {
          throw AppError.staleVersion();
        }
        await this.audit.record(tx, {
          orgId,
          actorUserId: auth.userId,
          action: 'stock_transfer.received',
          entityType: 'stock_transfer',
          entityId: id,
          correlationId: auth.requestId ?? null,
          after: { receivedDate: input.receivedDate, journalEntryId },
        });
        return this.present(tx, auth, id);
      },
    );
  }
}
