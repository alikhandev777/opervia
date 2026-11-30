import { Injectable } from '@nestjs/common';
import type { StockCount, StockCountList } from '@erp/contracts';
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
 * Stock counts (spec §9.1): snapshot expected quantities, record counts, submit, then post the
 * differences as ADJUSTMENT_GAIN/LOSS against INVENTORY_ADJUSTMENT. Posting refuses (COUNT_STALE)
 * when any counted item moved after the snapshot; refresh re-snapshots and keeps entered counts.
 */
@Injectable()
export class StockCountsService {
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

  private async present(db: Db, auth: OrgAuthContext, id: string): Promise<StockCount> {
    const found = await this.documents.getCount(db, auth.organizationId, id);
    if (!found) throw AppError.notFound('Stock count');
    await this.context.warehouse(db, auth, found.doc.warehouseId, false);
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
      warehouseId: doc.warehouseId,
      businessDate: doc.businessDate,
      status: doc.status as StockCount['status'],
      snapshotAt: doc.snapshotAt.toISOString(),
      notes: doc.notes,
      lines: found.lines
        .map((l) => ({
          id: l.id,
          variantId: l.variantId,
          sku: labels.sku(l.variantId),
          productName: labels.productName(l.variantId),
          lotId: l.lotId,
          lotNumber: labels.lotNumber(l.lotId),
          expectedQuantity: qtyText(l.expectedQuantity),
          countedQuantity: l.countedQuantity === null ? null : qtyText(l.countedQuantity),
        }))
        .sort((a, b) => a.productName.localeCompare(b.productName) || a.sku.localeCompare(b.sku)),
      createdAt: doc.createdAt.toISOString(),
      version: doc.version,
    };
  }

  async list(
    auth: OrgAuthContext,
    filters: { status?: string; warehouseId?: string },
    page: PageRequest,
  ): Promise<StockCountList> {
    const { rows, total } = await this.documents.listCounts(
      this.uow.db,
      auth.organizationId,
      { ...filters, branchId: auth.branchId },
      page,
    );
    return {
      items: rows.map(({ doc, lineCount, countedLines }) => ({
        id: doc.id,
        documentNumber: doc.documentNumber,
        warehouseId: doc.warehouseId,
        businessDate: doc.businessDate,
        status: doc.status as StockCount['status'],
        lineCount: Number(lineCount),
        countedLines: Number(countedLines),
      })),
      ...page,
      total,
    };
  }

  get(auth: OrgAuthContext, id: string) {
    return this.present(this.uow.db, auth, id);
  }

  private async snapshot(
    tx: TransactionContext,
    orgId: string,
    warehouseId: string,
    variantIds?: string[],
  ) {
    const stock = await this.inventory.stockInWarehouse(tx, orgId, warehouseId, variantIds);
    const lines = stock.map((s) => ({
      variantId: s.variantId,
      lotId: s.lotId,
      expectedQuantity: D(s.quantity).toFixed(6),
    }));
    for (const v of variantIds ?? []) {
      if (!lines.some((l) => l.variantId === v))
        lines.push({ variantId: v, lotId: null, expectedQuantity: '0' });
    }
    return lines;
  }

  create(
    auth: OrgAuthContext,
    input: {
      warehouseId: string;
      businessDate: string;
      notes?: string | null;
      variantIds?: string[];
    },
  ): Promise<StockCount> {
    return this.uow.run(async (tx) => {
      const orgId = auth.organizationId;
      await this.context.warehouse(tx, auth, input.warehouseId);
      if (input.variantIds?.length)
        await this.context.stockItems(tx, orgId, input.variantIds, { allowInactive: true });
      const documentNumber = await this.numbering.next(tx, {
        orgId,
        documentType: 'STOCK_COUNT',
        prefix: 'CNT',
        periodKey: yearKey(input.businessDate),
      });
      const doc = await this.documents.insertCount(tx, {
        orgId,
        warehouseId: input.warehouseId,
        businessDate: input.businessDate,
        documentNumber,
        notes: input.notes?.trim() || null,
        snapshotAt: new Date(),
        createdBy: auth.userId,
      });
      const lines = await this.snapshot(tx, orgId, input.warehouseId, input.variantIds);
      if (!lines.length)
        throw AppError.unprocessable(
          'NOTHING_TO_COUNT',
          'The warehouse has no stock; choose the products to count.',
        );
      await this.documents.upsertCountLines(tx, orgId, doc.id, lines);
      await this.audit.record(tx, {
        orgId,
        actorUserId: auth.userId,
        action: 'stock_count.created',
        entityType: 'stock_count',
        entityId: doc.id,
        correlationId: auth.requestId ?? null,
        after: { documentNumber, warehouseId: input.warehouseId, lines: lines.length },
      });
      return this.present(tx, auth, doc.id);
    });
  }

  record(
    auth: OrgAuthContext,
    id: string,
    input: {
      version: number;
      counts: { lineId: string; countedQuantity: string | null }[];
      addVariants?: string[];
    },
  ): Promise<StockCount> {
    return this.uow.run(async (tx) => {
      const orgId = auth.organizationId;
      const found = await this.documents.getCount(tx, orgId, id, true);
      if (!found) throw AppError.notFound('Stock count');
      await this.context.warehouse(tx, auth, found.doc.warehouseId);
      if (found.doc.status !== 'DRAFT')
        throw AppError.conflict('INVALID_STATE', 'Counts can be recorded only on a draft count.');
      if (found.doc.version !== input.version) throw AppError.staleVersion();
      for (const c of input.counts) {
        if (!(await this.documents.setCounted(tx, orgId, id, c.lineId, c.countedQuantity))) {
          throw AppError.unprocessable(
            'LINE_NOT_FOUND',
            'A count line does not belong to this count.',
          );
        }
      }
      if (input.addVariants?.length) {
        const items = await this.context.stockItems(tx, orgId, input.addVariants);
        for (const item of items.values()) {
          if (item.trackLots) {
            throw AppError.unprocessable(
              'LOT_REQUIRED',
              `${item.sku} is lot-tracked; record found stock with an opening/adjustment document that names the lot.`,
            );
          }
        }
        const existing = new Set(found.lines.filter((l) => !l.lotId).map((l) => l.variantId));
        await this.documents.upsertCountLines(
          tx,
          orgId,
          id,
          input.addVariants
            .filter((v) => !existing.has(v))
            .map((v) => ({ variantId: v, lotId: null, expectedQuantity: '0' })),
        );
      }
      if (!(await this.documents.updateCount(tx, orgId, id, input.version, {})))
        throw AppError.staleVersion();
      return this.present(tx, auth, id);
    });
  }

  refresh(auth: OrgAuthContext, id: string, version: number): Promise<StockCount> {
    return this.uow.run(async (tx) => {
      const orgId = auth.organizationId;
      const found = await this.documents.getCount(tx, orgId, id, true);
      if (!found) throw AppError.notFound('Stock count');
      await this.context.warehouse(tx, auth, found.doc.warehouseId);
      if (!['DRAFT', 'SUBMITTED'].includes(found.doc.status))
        throw AppError.conflict('INVALID_STATE', `The count is ${found.doc.status}.`);
      if (found.doc.version !== version) throw AppError.staleVersion();
      const variantIds = [...new Set(found.lines.map((l) => l.variantId))];
      const fresh = await this.snapshot(tx, orgId, found.doc.warehouseId, variantIds);
      // Lines that no longer have stock expect zero.
      for (const l of found.lines) {
        if (!fresh.some((f) => f.variantId === l.variantId && f.lotId === l.lotId)) {
          fresh.push({ variantId: l.variantId, lotId: l.lotId, expectedQuantity: '0' });
        }
      }
      await this.documents.upsertCountLines(tx, orgId, id, fresh);
      if (
        !(await this.documents.updateCount(tx, orgId, id, version, {
          status: 'DRAFT',
          snapshotAt: new Date(),
        }))
      )
        throw AppError.staleVersion();
      return this.present(tx, auth, id);
    });
  }

  submit(auth: OrgAuthContext, id: string, version: number): Promise<StockCount> {
    return this.uow.run(async (tx) => {
      const orgId = auth.organizationId;
      const found = await this.documents.getCount(tx, orgId, id, true);
      if (!found) throw AppError.notFound('Stock count');
      await this.context.warehouse(tx, auth, found.doc.warehouseId);
      if (found.doc.status !== 'DRAFT')
        throw AppError.conflict('INVALID_STATE', `The count is ${found.doc.status}.`);
      const missing = found.lines.filter((l) => l.countedQuantity === null).length;
      if (missing)
        throw AppError.unprocessable('COUNT_INCOMPLETE', `${missing} line(s) are not counted yet.`);
      if (
        !(await this.documents.updateCount(tx, orgId, id, version, {
          status: 'SUBMITTED',
          submittedBy: auth.userId,
        }))
      )
        throw AppError.staleVersion();
      return this.present(tx, auth, id);
    });
  }

  cancel(auth: OrgAuthContext, id: string, version: number): Promise<StockCount> {
    return this.uow.run(async (tx) => {
      const found = await this.documents.getCount(tx, auth.organizationId, id, true);
      if (!found) throw AppError.notFound('Stock count');
      await this.context.warehouse(tx, auth, found.doc.warehouseId, false);
      if (!['DRAFT', 'SUBMITTED'].includes(found.doc.status))
        throw AppError.conflict('INVALID_STATE', `The count is ${found.doc.status}.`);
      if (
        !(await this.documents.updateCount(tx, auth.organizationId, id, version, {
          status: 'CANCELLED',
        }))
      )
        throw AppError.staleVersion();
      return this.present(tx, auth, id);
    });
  }

  post(
    auth: OrgAuthContext,
    id: string,
    version: number,
    idempotencyKey: string,
  ): Promise<StockCount> {
    return this.idempotency.execute(
      {
        orgId: auth.organizationId,
        operationId: 'postStockCount',
        key: idempotencyKey,
        actorUserId: auth.userId,
        request: { id, version },
      },
      async (tx) => {
        const orgId = auth.organizationId;
        const found = await this.documents.getCount(tx, orgId, id, true);
        if (!found) throw AppError.notFound('Stock count');
        const { doc } = found;
        const warehouse = await this.context.warehouse(tx, auth, doc.warehouseId);
        if (doc.status !== 'SUBMITTED')
          throw AppError.conflict('INVALID_STATE', 'Submit the count before posting it.');
        if (doc.version !== version) throw AppError.staleVersion();
        await this.posting.assertPostingDate(tx, orgId, doc.businessDate, auth);
        const settings = await this.tenant.get(tx, orgId, true);
        const variantIds = [...new Set(found.lines.map((l) => l.variantId))].sort();
        // Lock every counted item first (deterministic order), then check nothing moved since the snapshot.
        for (const v of variantIds)
          await this.inventory.lockValuation(tx, orgId, doc.warehouseId, v);
        const moved = await this.inventory.movedSince(
          tx,
          orgId,
          doc.warehouseId,
          variantIds,
          doc.snapshotAt,
        );
        if (moved.length) {
          throw AppError.conflict(
            'COUNT_STALE',
            `${moved.length} counted item(s) moved after the snapshot. Refresh and recount them before posting.`,
          );
        }
        const source = {
          sourceType: 'stock_count',
          sourceId: id,
          documentNumber: doc.documentNumber as string,
          businessDate: doc.businessDate,
          userId: auth.userId,
        };
        let gains = D(0);
        let losses = D(0);
        const ordered = [...found.lines].sort((a, b) =>
          a.variantId < b.variantId
            ? -1
            : a.variantId > b.variantId
              ? 1
              : String(a.lotId).localeCompare(String(b.lotId)),
        );
        for (const line of ordered) {
          const diff = D(line.countedQuantity as string).minus(line.expectedQuantity);
          if (diff.isZero()) continue;
          if (diff.gt(0)) {
            const avg = await this.engine.averageCost(tx, orgId, doc.warehouseId, line.variantId);
            const value = avg
              .times(diff)
              .toDecimalPlaces(settings.currencyMinorUnits, ExactDecimal.ROUND_HALF_UP);
            await this.engine.receive(tx, orgId, {
              ...source,
              sourceLineId: line.id,
              warehouseId: doc.warehouseId,
              variantId: line.variantId,
              lotId: line.lotId,
              movementType: 'ADJUSTMENT_GAIN',
              quantity: diff,
              value,
            });
            gains = gains.plus(value);
          } else {
            const result = await this.engine.issue(tx, orgId, {
              ...source,
              sourceLineId: line.id,
              warehouseId: doc.warehouseId,
              variantId: line.variantId,
              movementType: 'ADJUSTMENT_LOSS',
              quantity: diff.negated(),
              lot: line.lotId,
              minorUnits: settings.currencyMinorUnits,
              rounding: settings.roundingMode,
            });
            losses = losses.plus(result.value);
          }
        }
        let journalEntryId: string | null = null;
        if (!gains.isZero() || !losses.isZero()) {
          const journal = await this.posting.postSystem(
            tx,
            orgId,
            {
              businessDate: doc.businessDate,
              description: `${doc.documentNumber} stock count differences`,
              branchId: warehouse.branchId,
              sourceType: 'stock_count',
              sourceId: id,
              sourceEvent: 'POSTED',
              lines: [
                { mappingKey: 'INVENTORY', amount: gains, description: 'Count gain' },
                { mappingKey: 'INVENTORY_ADJUSTMENT', amount: gains.negated() },
                { mappingKey: 'INVENTORY_ADJUSTMENT', amount: losses },
                { mappingKey: 'INVENTORY', amount: losses.negated(), description: 'Count loss' },
              ],
            },
            auth,
          );
          journalEntryId = journal.entry.id;
        }
        if (
          !(await this.documents.updateCount(tx, orgId, id, version, {
            status: 'POSTED',
            journalEntryId,
            postedBy: auth.userId,
            postedAt: new Date(),
          }))
        ) {
          throw AppError.staleVersion();
        }
        await this.audit.record(tx, {
          orgId,
          branchId: warehouse.branchId,
          actorUserId: auth.userId,
          action: 'stock_count.posted',
          entityType: 'stock_count',
          entityId: id,
          correlationId: auth.requestId ?? null,
          after: { gains: gains.toFixed(2), losses: losses.toFixed(2), journalEntryId },
        });
        return this.present(tx, auth, id);
      },
    );
  }
}
