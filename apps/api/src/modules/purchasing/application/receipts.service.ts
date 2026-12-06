import { Injectable } from '@nestjs/common';
import type {
  GoodsReceipt,
  SaveGoodsReceiptRequest,
  UninvoicedReceiptLineList,
} from '@erp/contracts';
import {
  goodsReceipts as receipts,
  goodsReceiptLines as lines,
  purchaseOrders,
  purchaseOrderLines,
  productVariants,
  units,
  type TransactionContext,
} from '@erp/db';
import { and, asc, eq, sql } from 'drizzle-orm';
import { UnitOfWork } from '../../../core/db/unit-of-work.ts';
import { AppError } from '../../../core/errors/app-error.ts';
import { AuditService } from '../../../core/platform/audit.service.ts';
import { IdempotencyService } from '../../../core/platform/idempotency.service.ts';
import { NumberingService } from '../../../core/platform/numbering.service.ts';
import type { OrgAuthContext } from '../../../core/security/auth-context.ts';
import { TenantSettingsService } from '../../../core/tenancy/tenant-settings.service.ts';
import { PostingService } from '../../accounting/public.ts';
import { InventoryEngine } from '../../inventory/public.ts';
import { TaxService } from '../../tax/public.ts';
import { scoped, type Db } from '../infrastructure/purchasing.repository.ts';
import { PurchaseContext, assertDraft, decimal, positiveBaseQuantity } from './purchase-context.ts';

export const availableToInvoice = (l: typeof lines.$inferSelect) =>
  decimal(l.acceptedQuantity).minus(l.invoicedQuantity).minus(l.returnedUnbilledQuantity);

@Injectable()
export class ReceiptsService {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly context: PurchaseContext,
    private readonly engine: InventoryEngine,
    private readonly posting: PostingService,
    private readonly tax: TaxService,
    private readonly tenant: TenantSettingsService,
    private readonly audit: AuditService,
    private readonly numbering: NumberingService,
    private readonly idem: IdempotencyService,
  ) {}

  async header(db: Db, auth: OrgAuthContext, id: string, lock = false) {
    const q = db
      .select()
      .from(receipts)
      .where(scoped(receipts, auth, id));
    const [doc] = await (lock ? q.for('update') : q);
    if (!doc) throw AppError.notFound('Goods receipt');
    return doc;
  }
  private lineQuery(db: Db) {
    return db
      .select({ line: lines, receipt: receipts, sku: productVariants.sku, unitCode: units.code })
      .from(lines)
      .innerJoin(
        receipts,
        and(eq(receipts.orgId, lines.orgId), eq(receipts.id, lines.goodsReceiptId)),
      )
      .innerJoin(
        productVariants,
        and(eq(productVariants.orgId, lines.orgId), eq(productVariants.id, lines.variantId)),
      )
      .innerJoin(units, and(eq(units.orgId, lines.orgId), eq(units.id, lines.unitId)));
  }
  async postedLine(tx: TransactionContext, auth: OrgAuthContext, id: string, lock = false) {
    const q = this.lineQuery(tx).where(
      and(scoped(receipts, auth), eq(receipts.status, 'POSTED'), eq(lines.id, id)),
    );
    const [found] = await (lock ? q.for('update', { of: lines }) : q);
    if (!found)
      throw AppError.unprocessable(
        'RECEIPT_LINE_NOT_FOUND',
        'Select a posted receipt line in this scope.',
      );
    return found;
  }
  async uninvoiced(auth: OrgAuthContext, vendorId: string): Promise<UninvoicedReceiptLineList> {
    const rows = await this.lineQuery(this.uow.db)
      .where(
        and(
          scoped(receipts, auth),
          eq(receipts.status, 'POSTED'),
          eq(receipts.vendorId, vendorId),
          sql`${lines.acceptedQuantity} > ${lines.invoicedQuantity} + ${lines.returnedUnbilledQuantity}`,
        ),
      )
      .orderBy(asc(receipts.businessDate), asc(receipts.id), asc(lines.lineNo));
    return {
      items: rows.map(({ line: l, receipt: r, sku, unitCode }) => ({
        goodsReceiptId: r.id,
        goodsReceiptNumber: r.documentNumber!,
        businessDate: r.businessDate,
        goodsReceiptLineId: l.id,
        variantId: l.variantId,
        sku,
        description: l.description,
        unitCode,
        invoiceableQuantity: availableToInvoice(l).toFixed(),
        unitPrice: l.unitPrice,
        discount: l.discount,
        taxGroupId: l.taxGroupId,
        provisionalValue: auth.permissions.has('inventory.cost.read')
          ? decimal(l.receiptValue!).minus(l.grniRelievedValue).toFixed()
          : null,
      })),
    };
  }
  async present(db: Db, auth: OrgAuthContext, id: string): Promise<GoodsReceipt> {
    const doc = await this.header(db, auth, id);
    const vendor = await this.context.repository.vendor(db, auth.organizationId, doc.vendorId);
    const [po] = doc.purchaseOrderId
      ? await db
          .select({ number: purchaseOrders.documentNumber })
          .from(purchaseOrders)
          .where(scoped(purchaseOrders, auth, doc.purchaseOrderId))
      : [];
    const rows = await this.lineQuery(db)
      .where(scoped(receipts, auth, id))
      .orderBy(asc(lines.lineNo));
    const costs = auth.permissions.has('inventory.cost.read');
    return {
      id,
      documentNumber: doc.documentNumber,
      vendorId: doc.vendorId,
      vendorName: vendor.name,
      branchId: doc.branchId,
      warehouseId: doc.warehouseId,
      purchaseOrderId: doc.purchaseOrderId,
      purchaseOrderNumber: po?.number ?? null,
      businessDate: doc.businessDate,
      status: doc.status as GoodsReceipt['status'],
      reference: doc.reference,
      notes: doc.notes,
      lines: rows.map(({ line: l, sku, unitCode }) => ({
        id: l.id,
        lineNo: l.lineNo,
        purchaseOrderLineId: l.purchaseOrderLineId,
        variantId: l.variantId,
        sku,
        description: l.description,
        unitId: l.unitId,
        unitCode,
        unitFactor: l.unitFactor,
        receivedQuantity: l.receivedQuantity,
        acceptedQuantity: l.acceptedQuantity,
        rejectedQuantity: l.rejectedQuantity,
        bonusQuantity: l.bonusQuantity,
        unitPrice: l.unitPrice,
        discount: l.discount,
        taxGroupId: l.taxGroupId,
        taxAmount: l.taxAmount,
        lotNumber: l.lotNumber,
        expiryDate: l.expiryDate,
        manufactureDate: l.manufactureDate,
        receiptValue: costs ? l.receiptValue : null,
        invoicedQuantity: l.invoicedQuantity,
        returnedQuantity: decimal(l.returnedBilledQuantity)
          .plus(l.returnedUnbilledQuantity)
          .toFixed(),
        invoiceableQuantity: doc.status === 'POSTED' ? availableToInvoice(l).toFixed() : '0',
      })),
      totalValue:
        doc.status === 'POSTED' && costs
          ? rows.reduce((s, { line }) => s.plus(line.receiptValue!), decimal(0)).toFixed()
          : null,
      journalEntryId: doc.journalEntryId,
      createdAt: doc.createdAt.toISOString(),
      version: doc.version,
    };
  }
  get(auth: OrgAuthContext, id: string) {
    return this.uow.run((tx) => this.present(tx, auth, id), { isolationLevel: 'repeatable read' });
  }
  private async order(
    tx: TransactionContext,
    auth: OrgAuthContext,
    id: string,
    warehouseId: string,
    vendorId: string,
    businessDate: string,
  ) {
    const [po] = await tx
      .select()
      .from(purchaseOrders)
      .where(scoped(purchaseOrders, auth, id))
      .for('update');
    if (
      !po ||
      po.warehouseId !== warehouseId ||
      po.vendorId !== vendorId ||
      !['APPROVED', 'PARTIALLY_RECEIVED'].includes(po.status) ||
      po.businessDate > businessDate
    )
      throw AppError.unprocessable(
        'PURCHASE_ORDER_MISMATCH',
        'Select an approved outstanding order for this vendor, warehouse and date.',
      );
    return tx
      .select()
      .from(purchaseOrderLines)
      .where(
        and(
          eq(purchaseOrderLines.orgId, auth.organizationId),
          eq(purchaseOrderLines.purchaseOrderId, id),
        ),
      )
      .orderBy(asc(purchaseOrderLines.id))
      .for('update');
  }
  save(auth: OrgAuthContext, input: SaveGoodsReceiptRequest, id?: string) {
    return this.uow.run(async (tx) => {
      if (id) assertDraft(await this.header(tx, auth, id, true), input.version);
      const orgId = auth.organizationId;
      const wh = await this.context.location(tx, auth, input.vendorId, input.warehouseId);
      const poLines = input.purchaseOrderId
        ? await this.order(
            tx,
            auth,
            input.purchaseOrderId,
            wh.id,
            input.vendorId,
            input.businessDate,
          )
        : [];
      const prepared = await this.context.lines(
        tx,
        orgId,
        input.lines.map((l) => ({ ...l, quantity: l.receivedQuantity })),
      );
      const items = await this.context.inventory.stockItems(
        tx,
        orgId,
        input.lines.map((l) => l.variantId),
      );
      const rows = prepared.map((base, i) => {
        const l = input.lines[i]!;
        const poLine = poLines.find((p) => p.id === l.purchaseOrderLineId);
        if (
          input.purchaseOrderId
            ? !poLine || poLine.variantId !== l.variantId || poLine.unitId !== base.unitId
            : !!l.purchaseOrderLineId
        )
          throw AppError.unprocessable(
            'PURCHASE_ORDER_LINE_MISMATCH',
            'Receipt lines must match the selected order, variant and unit.',
          );
        const accepted = decimal(l.receivedQuantity).minus(l.rejectedQuantity ?? '0');
        if (
          accepted.isNegative() ||
          (accepted.isZero() && !decimal(l.bonusQuantity ?? '0').isZero())
        )
          throw AppError.unprocessable(
            'INVALID_RECEIPT_QUANTITY',
            'Rejected quantity exceeds the delivery or bonus stock has no accepted units.',
          );
        positiveBaseQuantity(
          accepted.plus(l.bonusQuantity ?? '0').toFixed(),
          poLine?.unitFactor ?? base.unitFactor,
        );
        this.context.inventory.assertInboundLot(
          items.get(l.variantId)!,
          l.lotNumber,
          l.expiryDate,
          i + 1,
        );
        if (l.manufactureDate && l.expiryDate && l.manufactureDate > l.expiryDate)
          throw AppError.unprocessable('INVALID_LOT_DATES', 'Expiry precedes manufacture.');
        if (l.taxAmount != null && decimal(l.taxAmount).isNegative())
          throw AppError.unprocessable(
            'INVALID_TAX_AMOUNT',
            `Line ${i + 1}: tax cannot be negative.`,
          );
        return {
          ...base,
          unitFactor: poLine?.unitFactor ?? base.unitFactor,
          purchaseOrderLineId: l.purchaseOrderLineId ?? null,
          receivedQuantity: l.receivedQuantity,
          acceptedQuantity: accepted.toFixed(),
          rejectedQuantity: l.rejectedQuantity ?? '0',
          bonusQuantity: l.bonusQuantity ?? '0',
          taxAmount: l.taxAmount ?? null,
          lotNumber: l.lotNumber?.trim() ?? null,
          expiryDate: l.expiryDate ?? null,
          manufactureDate: l.manufactureDate ?? null,
        };
      });
      const values = {
        warehouseId: wh.id,
        branchId: wh.branchId,
        vendorId: input.vendorId,
        businessDate: input.businessDate,
        notes: input.notes ?? null,
        reference: input.reference ?? null,
        purchaseOrderId: input.purchaseOrderId ?? null,
      };
      const [row] = id
        ? await tx
            .update(receipts)
            .set({ ...values, updatedAt: new Date(), version: sql`${receipts.version}+1` })
            .where(scoped(receipts, auth, id))
            .returning()
        : await tx
            .insert(receipts)
            .values({
              ...values,
              orgId,
              createdBy: auth.userId,
              // Numbered when first saved, so a held GRN already has its number (gaps allowed).
              documentNumber: await this.numbering.next(tx, {
                orgId,
                documentType: 'GOODS_RECEIPT',
                prefix: 'GRN',
                periodKey: input.businessDate.slice(0, 4),
              }),
            })
            .returning();
      if (id)
        await tx.delete(lines).where(and(eq(lines.orgId, orgId), eq(lines.goodsReceiptId, id)));
      await tx.insert(lines).values(rows.map((l) => ({ ...l, goodsReceiptId: row!.id })));
      await this.event(tx, auth, row!.id, id ? 'updated' : 'created');
      return this.present(tx, auth, row!.id);
    });
  }
  cancel(auth: OrgAuthContext, id: string, version: number) {
    return this.uow.run(async (tx) => {
      assertDraft(await this.header(tx, auth, id, true), version);
      await tx
        .update(receipts)
        .set({ status: 'CANCELLED', version: version + 1, updatedAt: new Date() })
        .where(scoped(receipts, auth, id));
      await this.event(tx, auth, id, 'cancelled');
      return this.present(tx, auth, id);
    });
  }
  post(auth: OrgAuthContext, id: string, version: number, key: string) {
    return this.idem.execute(
      {
        orgId: auth.organizationId,
        operationId: 'postGoodsReceipt',
        key,
        actorUserId: auth.userId,
        request: {
          id,
          version,
          branchId: auth.branchId,
          costs: auth.permissions.has('inventory.cost.read'),
        },
      },
      async (tx) => {
        const orgId = auth.organizationId;
        const doc = await this.header(tx, auth, id, true);
        assertDraft(doc, version);
        await this.context.location(tx, auth, doc.vendorId, doc.warehouseId);
        await this.posting.assertPostingDate(tx, orgId, doc.businessDate, auth);
        const poLines = doc.purchaseOrderId
          ? await this.order(
              tx,
              auth,
              doc.purchaseOrderId,
              doc.warehouseId,
              doc.vendorId,
              doc.businessDate,
            )
          : [];
        const rows = await tx
          .select()
          .from(lines)
          .where(and(eq(lines.orgId, orgId), eq(lines.goodsReceiptId, id)))
          .orderBy(asc(lines.variantId), asc(lines.lineNo));
        const items = await this.context.inventory.stockItems(
          tx,
          orgId,
          rows.map((l) => l.variantId),
        );
        const number =
          doc.documentNumber ??
          (await this.numbering.next(tx, {
            orgId,
            documentType: 'GOODS_RECEIPT',
            prefix: 'GRN',
            periodKey: doc.businessDate.slice(0, 4),
          }));
        const quote = await this.tax.quoteWith(tx, orgId, {
          transactionType: 'PURCHASE',
          businessDate: doc.businessDate,
          lines: rows.map((l) => ({
            variantId: l.variantId,
            taxGroupId: l.taxGroupId,
            quantity: l.acceptedQuantity,
            unitPrice: l.unitPrice,
            discount: decimal(l.discount).times(l.acceptedQuantity).toFixed(),
            referenceUnitFactor: l.unitFactor,
          })),
        });
        let total = decimal(0);
        for (const [i, l] of rows.entries()) {
          const quantity = positiveBaseQuantity(
            decimal(l.acceptedQuantity).plus(l.bonusQuantity).toFixed(),
            l.unitFactor,
          );
          // Typed tax is claimable input tax (booked on the supplier invoice): stock is valued at
          // the net amount. Otherwise non-recoverable group taxes are capitalized as before.
          const value = decimal(
            l.taxAmount != null ? quote.lines[i]!.net : quote.lines[i]!.capitalizableCost,
          );
          this.context.inventory.assertInboundLot(
            items.get(l.variantId)!,
            l.lotNumber,
            l.expiryDate,
            l.lineNo,
          );
          const lot = l.lotNumber
            ? await this.engine.ensureLot(tx, orgId, {
                variantId: l.variantId,
                lotNumber: l.lotNumber,
                expiryDate: l.expiryDate,
                manufactureDate: l.manufactureDate,
                receivedDate: doc.businessDate,
              })
            : null;
          if (doc.purchaseOrderId) {
            const po = poLines.find((p) => p.id === l.purchaseOrderLineId);
            if (!po || po.variantId !== l.variantId || po.unitId !== l.unitId)
              throw AppError.unprocessable(
                'PURCHASE_ORDER_LINE_MISMATCH',
                'The receipt no longer matches the order.',
              );
            const after = decimal(po.receivedQuantity).plus(l.acceptedQuantity);
            if (after.gt(po.orderedQuantity) && !auth.permissions.has('purchasing.receive.over'))
              throw AppError.unprocessable(
                'OVER_RECEIPT',
                'Accepted quantity exceeds the outstanding order.',
              );
            po.receivedQuantity = after.toFixed();
            await tx
              .update(purchaseOrderLines)
              .set({ receivedQuantity: po.receivedQuantity })
              .where(and(eq(purchaseOrderLines.orgId, orgId), eq(purchaseOrderLines.id, po.id)));
          }
          await this.engine.receive(tx, orgId, {
            warehouseId: doc.warehouseId,
            variantId: l.variantId,
            lotId: lot?.id ?? null,
            movementType: 'GOODS_RECEIPT',
            quantity,
            value,
            documentNumber: number,
            businessDate: doc.businessDate,
            sourceType: 'goods_receipt',
            sourceId: id,
            sourceLineId: l.id,
            userId: auth.userId,
          });
          await tx
            .update(lines)
            .set({ lotId: lot?.id ?? null, receiptValue: value.toFixed() })
            .where(and(eq(lines.orgId, orgId), eq(lines.id, l.id)));
          await this.context.catalog.setLastPurchaseCost(
            tx,
            orgId,
            l.variantId,
            value.div(quantity).toFixed(6),
          );
          total = total.plus(value);
        }
        if (doc.purchaseOrderId)
          await tx
            .update(purchaseOrders)
            .set({
              status: poLines.every((p) => decimal(p.receivedQuantity).gte(p.orderedQuantity))
                ? 'RECEIVED'
                : 'PARTIALLY_RECEIVED',
              version: sql`${purchaseOrders.version}+1`,
              updatedAt: new Date(),
            })
            .where(scoped(purchaseOrders, auth, doc.purchaseOrderId));
        const journal = total.isZero()
          ? null
          : await this.posting.postSystem(
              tx,
              orgId,
              {
                businessDate: doc.businessDate,
                description: number,
                branchId: doc.branchId,
                sourceType: 'goods_receipt',
                sourceId: id,
                sourceEvent: 'POST',
                lines: [
                  { mappingKey: 'INVENTORY', amount: total },
                  { mappingKey: 'GRNI', amount: total.negated() },
                ],
              },
              auth,
            );
        await tx
          .update(receipts)
          .set({
            journalEntryId: journal?.entry.id ?? null,
            documentNumber: number,
            postedAt: new Date(),
            postedBy: auth.userId,
            status: 'POSTED',
            version: version + 1,
            updatedAt: new Date(),
          })
          .where(scoped(receipts, auth, id));
        await this.event(tx, auth, id, 'posted');
        return this.present(tx, auth, id);
      },
    );
  }
  private event(tx: TransactionContext, auth: OrgAuthContext, id: string, action: string) {
    return this.audit.record(tx, {
      orgId: auth.organizationId,
      actorUserId: auth.userId,
      correlationId: auth.requestId ?? null,
      action: 'goods_receipt.' + action,
      entityType: 'goods_receipt',
      entityId: id,
    });
  }
}
