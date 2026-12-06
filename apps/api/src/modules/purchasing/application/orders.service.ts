import { Injectable } from '@nestjs/common';
import type { PurchaseOrder, SavePurchaseOrderRequest } from '@erp/contracts';
import {
  purchaseOrders as orders,
  purchaseOrderLines as lines,
  units,
  productVariants,
  type TransactionContext,
} from '@erp/db';
import { and, asc, eq, sql } from 'drizzle-orm';
import { UnitOfWork } from '../../../core/db/unit-of-work.ts';
import { AppError } from '../../../core/errors/app-error.ts';
import { AuditService } from '../../../core/platform/audit.service.ts';
import { NumberingService } from '../../../core/platform/numbering.service.ts';
import type { OrgAuthContext } from '../../../core/security/auth-context.ts';
import { TenantSettingsService } from '../../../core/tenancy/tenant-settings.service.ts';
import { scoped, type Db } from '../infrastructure/purchasing.repository.ts';
import { PurchaseContext, assertDraft, decimal } from './purchase-context.ts';

@Injectable()
export class OrdersService {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly context: PurchaseContext,
    private readonly numbering: NumberingService,
    private readonly audit: AuditService,
    private readonly tenant: TenantSettingsService,
  ) {}
  private async header(db: Db, auth: OrgAuthContext, id: string, lock = false) {
    const query = db
      .select()
      .from(orders)
      .where(scoped(orders, auth, id));
    const [doc] = await (lock ? query.for('update') : query);
    if (!doc) throw AppError.notFound('Purchase order');
    return doc;
  }
  async present(db: Db, auth: OrgAuthContext, id: string): Promise<PurchaseOrder> {
    const doc = await this.header(db, auth, id);
    const vendor = await this.context.repository.vendor(db, auth.organizationId, doc.vendorId);
    const settings = await this.tenant.get(db, auth.organizationId);
    const rows = await db
      .select({ line: lines, sku: productVariants.sku, unitCode: units.code })
      .from(lines)
      .innerJoin(units, and(eq(units.id, lines.unitId), eq(units.orgId, lines.orgId)))
      .innerJoin(
        productVariants,
        and(eq(productVariants.id, lines.variantId), eq(productVariants.orgId, lines.orgId)),
      )
      .where(and(eq(lines.orgId, auth.organizationId), eq(lines.purchaseOrderId, id)))
      .orderBy(asc(lines.lineNo));
    const items = rows.map(({ line: l, sku, unitCode }) => ({
      id: l.id,
      lineNo: l.lineNo,
      variantId: l.variantId,
      sku,
      description: l.description,
      unitId: l.unitId,
      unitCode,
      unitFactor: l.unitFactor,
      orderedQuantity: l.orderedQuantity,
      receivedQuantity: l.receivedQuantity,
      unitPrice: l.unitPrice,
      discount: l.discount,
      taxGroupId: l.taxGroupId,
      lineNet: decimal(l.unitPrice)
        .minus(l.discount)
        .times(l.orderedQuantity)
        .toFixed(settings.currencyMinorUnits, settings.roundingMode === 'HALF_EVEN' ? 6 : 4),
    }));
    return {
      id,
      documentNumber: doc.documentNumber,
      vendorId: doc.vendorId,
      vendorName: vendor.name,
      branchId: doc.branchId,
      warehouseId: doc.warehouseId,
      businessDate: doc.businessDate,
      expectedDate: doc.expectedDate,
      status: doc.status as PurchaseOrder['status'],
      reference: doc.reference,
      notes: doc.notes,
      lines: items,
      netTotal: items
        .reduce((s, l) => s.plus(l.lineNet), decimal(0))
        .toFixed(settings.currencyMinorUnits),
      approvedAt: doc.approvedAt?.toISOString() ?? null,
      createdAt: doc.createdAt.toISOString(),
      version: doc.version,
    };
  }
  /** Preview of the number a new GRN or purchase order would get (same sequences as saving). */
  async nextNumber(
    auth: OrgAuthContext,
    documentType: 'GOODS_RECEIPT' | 'PURCHASE_ORDER',
    businessDate: string,
  ) {
    return {
      documentNumber: await this.numbering.peek(this.uow.db, {
        orgId: auth.organizationId,
        documentType,
        prefix: documentType === 'GOODS_RECEIPT' ? 'GRN' : 'PO',
        periodKey: businessDate.slice(0, 4),
      }),
    };
  }
  get(auth: OrgAuthContext, id: string) {
    return this.uow.run((tx) => this.present(tx, auth, id), { isolationLevel: 'repeatable read' });
  }
  save(auth: OrgAuthContext, input: SavePurchaseOrderRequest, id?: string) {
    return this.uow.run(async (tx) => {
      if (id) assertDraft(await this.header(tx, auth, id, true), input.version);
      const orgId = auth.organizationId;
      const warehouse = await this.context.location(tx, auth, input.vendorId, input.warehouseId);
      const prepared = await this.context.lines(tx, orgId, input.lines);
      const values = {
        vendorId: input.vendorId,
        warehouseId: warehouse.id,
        branchId: warehouse.branchId,
        businessDate: input.businessDate,
        expectedDate: input.expectedDate ?? null,
        reference: input.reference ?? null,
        notes: input.notes ?? null,
      };
      const [row] = id
        ? await tx
            .update(orders)
            .set({ ...values, updatedAt: new Date(), version: sql`${orders.version}+1` })
            .where(scoped(orders, auth, id))
            .returning()
        : await tx
            .insert(orders)
            .values({
              ...values,
              orgId,
              createdBy: auth.userId,
              // Numbered when first saved, so a held order already has its number (gaps allowed).
              documentNumber: await this.numbering.next(tx, {
                orgId,
                documentType: 'PURCHASE_ORDER',
                prefix: 'PO',
                periodKey: input.businessDate.slice(0, 4),
              }),
            })
            .returning();
      const savedId = row!.id;
      if (id)
        await tx.delete(lines).where(and(eq(lines.orgId, orgId), eq(lines.purchaseOrderId, id)));
      await tx.insert(lines).values(
        prepared.map((l, i) => ({
          ...l,
          purchaseOrderId: savedId,
          orderedQuantity: input.lines[i]!.quantity,
        })),
      );
      await this.event(tx, auth, savedId, id ? 'updated' : 'created');
      return this.present(tx, auth, savedId);
    });
  }
  transition(
    auth: OrgAuthContext,
    id: string,
    version: number,
    target: 'APPROVED' | 'CLOSED' | 'CANCELLED',
  ) {
    return this.uow.run(async (tx) => {
      const doc = await this.header(tx, auth, id, true);
      if (version !== doc.version) throw AppError.staleVersion();
      const allowed =
        target === 'APPROVED'
          ? ['DRAFT']
          : target === 'CLOSED'
            ? ['APPROVED', 'PARTIALLY_RECEIVED']
            : ['DRAFT', 'APPROVED'];
      if (!allowed.includes(doc.status))
        throw AppError.conflict(
          'INVALID_STATE',
          'This order cannot make the requested transition.',
        );
      const approved =
        target === 'APPROVED'
          ? {
              approvedBy: auth.userId,
              approvedAt: new Date(),
              documentNumber:
                doc.documentNumber ??
                (await this.numbering.next(tx, {
                  orgId: auth.organizationId,
                  documentType: 'PURCHASE_ORDER',
                  prefix: 'PO',
                  periodKey: doc.businessDate.slice(0, 4),
                })),
            }
          : {};
      await tx
        .update(orders)
        .set({ ...approved, status: target, updatedAt: new Date(), version: version + 1 })
        .where(scoped(orders, auth, id));
      await this.event(tx, auth, id, target.toLowerCase());
      return this.present(tx, auth, id);
    });
  }
  private event(tx: TransactionContext, auth: OrgAuthContext, id: string, action: string) {
    return this.audit.record(tx, {
      orgId: auth.organizationId,
      actorUserId: auth.userId,
      correlationId: auth.requestId ?? null,
      action: 'purchase_order.' + action,
      entityType: 'purchase_order',
      entityId: id,
    });
  }
}
