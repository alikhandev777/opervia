import { Injectable } from '@nestjs/common';
import type {
  SaveStockAdjustmentRequest,
  StockAdjustment,
  StockAdjustmentList,
} from '@erp/contracts';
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
import { PostingService, type SystemJournalLine } from '../../accounting/public.ts';
import { StockDocumentsRepository } from '../infrastructure/stock-documents.repository.ts';
import { InventoryContext, moneyText, qtyText, yearKey } from './inventory-context.ts';
import { InventoryEngine } from './inventory-engine.service.ts';

type Db = Database | TransactionContext;
type Kind = StockAdjustment['kind'];
const PREFIX: Record<Kind, string> = { OPENING: 'OPN', ADJUSTMENT: 'ADJ', WRITE_OFF: 'WOF' };
const OFFSET: Record<Kind, string> = {
  OPENING: 'OPENING_BALANCE_EQUITY',
  ADJUSTMENT: 'INVENTORY_ADJUSTMENT',
  WRITE_OFF: 'INVENTORY_ADJUSTMENT',
};
const D = (v: string | number) => new ExactDecimal(v);

/**
 * Opening stock, approved stock adjustments and expiry/damage write-offs (spec §9.1, §12.2):
 * opening Dr INVENTORY / Cr OPENING_BALANCE_EQUITY; gain Dr INVENTORY / Cr INVENTORY_ADJUSTMENT;
 * loss and write-off Dr INVENTORY_ADJUSTMENT / Cr INVENTORY at the weighted-average cost.
 */
@Injectable()
export class StockAdjustmentsService {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly idempotency: IdempotencyService,
    private readonly documents: StockDocumentsRepository,
    private readonly context: InventoryContext,
    private readonly engine: InventoryEngine,
    private readonly posting: PostingService,
    private readonly numbering: NumberingService,
    private readonly tenant: TenantSettingsService,
    private readonly audit: AuditService,
  ) {}

  private costsVisible(auth: OrgAuthContext) {
    return auth.permissions.has('inventory.cost.read');
  }

  private async present(db: Db, auth: OrgAuthContext, id: string): Promise<StockAdjustment> {
    const found = await this.documents.getAdjustment(db, auth.organizationId, id);
    if (!found) throw AppError.notFound('Stock adjustment');
    await this.context.warehouse(db, auth, found.doc.warehouseId, false);
    const settings = await this.tenant.get(db, auth.organizationId);
    const labels = await this.context.labels(
      db,
      auth.organizationId,
      found.lines.map((l) => l.variantId),
      found.lines.map((l) => l.lotId),
    );
    const costs = this.costsVisible(auth);
    const { doc } = found;
    return {
      id: doc.id,
      documentNumber: doc.documentNumber,
      kind: doc.kind as Kind,
      warehouseId: doc.warehouseId,
      businessDate: doc.businessDate,
      status: doc.status as StockAdjustment['status'],
      reason: doc.reason,
      notes: doc.notes,
      lines: found.lines.map((l) => ({
        id: l.id,
        lineNo: l.lineNo,
        variantId: l.variantId,
        sku: labels.sku(l.variantId),
        productName: labels.productName(l.variantId),
        quantity: qtyText(l.quantity),
        unitCost: costs && l.unitCost ? qtyText(l.unitCost) : null,
        lotNumber: l.lotNumber ?? labels.lotNumber(l.lotId),
        expiryDate: l.expiryDate,
        postedValue: costs ? moneyText(l.postedValue, settings.currencyMinorUnits) : null,
      })),
      journalEntryId: doc.journalEntryId,
      createdAt: doc.createdAt.toISOString(),
      version: doc.version,
    };
  }

  async list(
    auth: OrgAuthContext,
    filters: { status?: string; kind?: string; warehouseId?: string },
    page: PageRequest,
  ): Promise<StockAdjustmentList> {
    const { rows, total } = await this.documents.listAdjustments(
      this.uow.db,
      auth.organizationId,
      { ...filters, branchId: auth.branchId },
      page,
    );
    return {
      items: rows.map(({ doc, lineCount }) => ({
        id: doc.id,
        documentNumber: doc.documentNumber,
        kind: doc.kind as Kind,
        warehouseId: doc.warehouseId,
        businessDate: doc.businessDate,
        status: doc.status as StockAdjustment['status'],
        reason: doc.reason,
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
    input: SaveStockAdjustmentRequest,
  ) {
    await this.context.warehouse(tx, auth, input.warehouseId);
    if (input.kind === 'OPENING' && !this.costsVisible(auth)) {
      throw new AppError(
        403,
        'PERMISSION_DENIED',
        'Forbidden',
        'Missing permission: inventory.cost.read',
      );
    }
    const items = await this.context.stockItems(
      tx,
      auth.organizationId,
      input.lines.map((l) => l.variantId),
    );
    return input.lines.map((line, i) => {
      const n = i + 1;
      const qty = D(line.quantity);
      if (qty.isZero())
        throw AppError.unprocessable('INVALID_QUANTITY', `Line ${n}: quantity cannot be zero.`);
      if (input.kind === 'OPENING' && (qty.lt(0) || !line.unitCost)) {
        throw AppError.unprocessable(
          'OPENING_LINE_INVALID',
          `Line ${n}: opening stock needs a positive quantity and a unit cost.`,
        );
      }
      if (input.kind === 'WRITE_OFF' && qty.gt(0)) {
        throw AppError.unprocessable(
          'WRITE_OFF_LINE_INVALID',
          `Line ${n}: write-off quantities are negative.`,
        );
      }
      if (line.unitCost && !this.costsVisible(auth)) {
        throw new AppError(
          403,
          'PERMISSION_DENIED',
          'Forbidden',
          'Missing permission: inventory.cost.read',
        );
      }
      const item = items.get(line.variantId)!;
      if (qty.gt(0)) this.context.assertInboundLot(item, line.lotNumber, line.expiryDate, n);
      else if (!item.trackLots && line.lotNumber) {
        throw AppError.unprocessable(
          'LOT_NOT_TRACKED',
          `Line ${n}: ${item.sku} is not lot-tracked.`,
        );
      }
      return {
        variantId: line.variantId,
        quantity: qty.toFixed(6),
        unitCost: qty.gt(0) && line.unitCost ? line.unitCost : null,
        lotNumber: line.lotNumber?.trim() || null,
        expiryDate: qty.gt(0) && item.trackExpiry ? (line.expiryDate ?? null) : null,
      };
    });
  }

  create(auth: OrgAuthContext, input: SaveStockAdjustmentRequest): Promise<StockAdjustment> {
    return this.uow.run(async (tx) => {
      const lines = await this.validate(tx, auth, input);
      const doc = await this.documents.insertAdjustment(
        tx,
        {
          orgId: auth.organizationId,
          kind: input.kind,
          warehouseId: input.warehouseId,
          businessDate: input.businessDate,
          reason: input.reason.trim(),
          notes: input.notes?.trim() || null,
          createdBy: auth.userId,
        },
        lines,
      );
      await this.audit.record(tx, {
        orgId: auth.organizationId,
        actorUserId: auth.userId,
        action: 'stock_adjustment.created',
        entityType: 'stock_adjustment',
        entityId: doc.id,
        correlationId: auth.requestId ?? null,
        after: { kind: input.kind, warehouseId: input.warehouseId, lines: lines.length },
      });
      return this.present(tx, auth, doc.id);
    });
  }

  update(
    auth: OrgAuthContext,
    id: string,
    input: SaveStockAdjustmentRequest,
  ): Promise<StockAdjustment> {
    if (!input.version)
      return Promise.reject(
        AppError.validation([
          { field: 'body.version', code: 'required', message: 'Version is required' },
        ]),
      );
    return this.uow.run(async (tx) => {
      const found = await this.documents.getAdjustment(tx, auth.organizationId, id, true);
      if (!found) throw AppError.notFound('Stock adjustment');
      await this.context.warehouse(tx, auth, found.doc.warehouseId);
      if (found.doc.status !== 'DRAFT')
        throw AppError.conflict('INVALID_STATE', 'Only draft adjustments can be changed.');
      const lines = await this.validate(tx, auth, input);
      const row = await this.documents.updateAdjustment(
        tx,
        auth.organizationId,
        id,
        input.version as number,
        {
          kind: input.kind,
          warehouseId: input.warehouseId,
          businessDate: input.businessDate,
          reason: input.reason.trim(),
          notes: input.notes?.trim() || null,
        },
      );
      if (!row) throw AppError.staleVersion();
      await this.documents.replaceAdjustmentLines(tx, auth.organizationId, id, lines);
      return this.present(tx, auth, id);
    });
  }

  cancel(auth: OrgAuthContext, id: string, version: number): Promise<StockAdjustment> {
    return this.uow.run(async (tx) => {
      const found = await this.documents.getAdjustment(tx, auth.organizationId, id, true);
      if (!found) throw AppError.notFound('Stock adjustment');
      await this.context.warehouse(tx, auth, found.doc.warehouseId, false);
      if (found.doc.status !== 'DRAFT')
        throw AppError.conflict('INVALID_STATE', 'Only draft adjustments can be cancelled.');
      if (
        !(await this.documents.updateAdjustment(tx, auth.organizationId, id, version, {
          status: 'CANCELLED',
        }))
      )
        throw AppError.staleVersion();
      await this.audit.record(tx, {
        orgId: auth.organizationId,
        actorUserId: auth.userId,
        action: 'stock_adjustment.cancelled',
        entityType: 'stock_adjustment',
        entityId: id,
        correlationId: auth.requestId ?? null,
      });
      return this.present(tx, auth, id);
    });
  }

  post(
    auth: OrgAuthContext,
    id: string,
    version: number,
    idempotencyKey: string,
  ): Promise<StockAdjustment> {
    return this.idempotency.execute(
      {
        orgId: auth.organizationId,
        operationId: 'postStockAdjustment',
        key: idempotencyKey,
        actorUserId: auth.userId,
        request: { id, version },
      },
      async (tx) => {
        const orgId = auth.organizationId;
        const found = await this.documents.getAdjustment(tx, orgId, id, true);
        if (!found) throw AppError.notFound('Stock adjustment');
        const { doc } = found;
        const warehouse = await this.context.warehouse(tx, auth, doc.warehouseId);
        if (doc.status !== 'DRAFT')
          throw AppError.conflict('INVALID_STATE', `The adjustment is ${doc.status}.`);
        if (doc.version !== version) throw AppError.staleVersion();
        const kind = doc.kind as Kind;
        await this.posting.assertPostingDate(tx, orgId, doc.businessDate, auth);
        const settings = await this.tenant.get(tx, orgId, true);
        const items = await this.context.stockItems(
          tx,
          orgId,
          found.lines.map((l) => l.variantId),
        );
        const documentNumber = await this.numbering.next(tx, {
          orgId,
          documentType: `STOCK_${kind}`,
          prefix: PREFIX[kind],
          periodKey: yearKey(doc.businessDate),
        });
        const source = {
          sourceType: 'stock_adjustment',
          sourceId: id,
          documentNumber,
          businessDate: doc.businessDate,
          userId: auth.userId,
        };

        let gains = D(0);
        let losses = D(0);
        const ordered = [...found.lines].sort((a, b) =>
          a.variantId < b.variantId ? -1 : a.variantId > b.variantId ? 1 : a.lineNo - b.lineNo,
        );
        for (const line of ordered) {
          const qty = D(line.quantity);
          const item = items.get(line.variantId)!;
          if (qty.gt(0)) {
            let lotId: string | null = null;
            if (item.trackLots) {
              lotId = (
                await this.engine.ensureLot(tx, orgId, {
                  variantId: line.variantId,
                  lotNumber: line.lotNumber as string,
                  expiryDate: line.expiryDate,
                  manufactureDate: null,
                  receivedDate: doc.businessDate,
                })
              ).id;
            }
            // Gain valued at: the line's cost, else the warehouse average cost, else the product's
            // cost price (reference cost), else its last purchase cost, else zero. A missing cost
            // never blocks a count correction; a zero-cost gain simply adds no value.
            let unitCost = line.unitCost
              ? D(line.unitCost)
              : await this.engine.averageCost(tx, orgId, doc.warehouseId, line.variantId);
            if (!line.unitCost && unitCost.isZero()) {
              const fallback = [item.referenceCost, item.lastPurchaseCost].find(
                (c) => c != null && D(c).gt(0),
              );
              unitCost = fallback ? D(fallback) : D(0);
            }
            const value = unitCost
              .times(qty)
              .toDecimalPlaces(settings.currencyMinorUnits, ExactDecimal.ROUND_HALF_UP);
            await this.engine.receive(tx, orgId, {
              ...source,
              sourceLineId: line.id,
              warehouseId: doc.warehouseId,
              variantId: line.variantId,
              lotId,
              movementType: kind === 'OPENING' ? 'OPENING' : 'ADJUSTMENT_GAIN',
              quantity: qty,
              value,
            });
            gains = gains.plus(value);
            await this.documents.setAdjustmentLinePosting(tx, line.id, {
              lotId,
              postedValue: value.toFixed(6),
            });
          } else {
            let lot: string | null | 'FEFO' = null;
            if (item.trackLots) {
              if (line.lotNumber) {
                const existing = await this.engine.findLotId(
                  tx,
                  orgId,
                  line.variantId,
                  line.lotNumber,
                );
                if (!existing)
                  throw AppError.unprocessable(
                    'LOT_NOT_FOUND',
                    `Line ${line.lineNo}: lot ${line.lotNumber} does not exist.`,
                  );
                lot = existing;
              } else lot = 'FEFO';
            }
            const result = await this.engine.issue(tx, orgId, {
              ...source,
              sourceLineId: line.id,
              warehouseId: doc.warehouseId,
              variantId: line.variantId,
              movementType: kind === 'WRITE_OFF' ? 'EXPIRY_WRITE_OFF' : 'ADJUSTMENT_LOSS',
              quantity: qty.negated(),
              lot,
              minorUnits: settings.currencyMinorUnits,
              rounding: settings.roundingMode,
            });
            losses = losses.plus(result.value);
            const lotId =
              result.allocations.length === 1 ? (result.allocations[0]?.lotId ?? null) : null;
            await this.documents.setAdjustmentLinePosting(tx, line.id, {
              lotId,
              postedValue: result.value.negated().toFixed(6),
            });
          }
        }

        let journalEntryId: string | null = null;
        if (!gains.isZero() || !losses.isZero()) {
          const lines: SystemJournalLine[] = [
            { mappingKey: 'INVENTORY', amount: gains, description: 'Stock in' },
            { mappingKey: OFFSET[kind], amount: gains.negated() },
            { mappingKey: OFFSET[kind], amount: losses },
            { mappingKey: 'INVENTORY', amount: losses.negated(), description: 'Stock out' },
          ];
          const journal = await this.posting.postSystem(
            tx,
            orgId,
            {
              businessDate: doc.businessDate,
              description: `${documentNumber} ${doc.reason}`,
              branchId: warehouse.branchId,
              sourceType: 'stock_adjustment',
              sourceId: id,
              sourceEvent: 'POSTED',
              lines,
            },
            auth,
          );
          journalEntryId = journal.entry.id;
        }
        const updated = await this.documents.updateAdjustment(tx, orgId, id, version, {
          status: 'POSTED',
          documentNumber,
          journalEntryId,
          postedBy: auth.userId,
          postedAt: new Date(),
        });
        if (!updated) throw AppError.staleVersion();
        await this.audit.record(tx, {
          orgId,
          branchId: warehouse.branchId,
          actorUserId: auth.userId,
          action: 'stock_adjustment.posted',
          entityType: 'stock_adjustment',
          entityId: id,
          correlationId: auth.requestId ?? null,
          after: {
            documentNumber,
            kind,
            gains: gains.toFixed(2),
            losses: losses.toFixed(2),
            journalEntryId,
          },
        });
        return this.present(tx, auth, id);
      },
    );
  }
}
