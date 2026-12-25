import { Injectable } from '@nestjs/common';
import type { PurchaseReturn, SavePurchaseReturnRequest } from '@erp/contracts';
import {
  purchaseReturns as returns,
  purchaseReturnLines as lines,
  purchaseInvoices,
  purchaseInvoiceLines,
  goodsReceiptLines,
  type TransactionContext,
} from '@erp/db';
import { ExactDecimal, type RoundingMode } from '@erp/domain';
import { and, asc, eq, lte } from 'drizzle-orm';
import { AppError } from '../../../core/errors/app-error.ts';
import type { OrgAuthContext } from '../../../core/security/auth-context.ts';
import { InventoryEngine } from '../../inventory/public.ts';
import { scoped } from '../infrastructure/purchasing.repository.ts';
import { assertDraft, decimal, positiveBaseQuantity } from './purchase-context.ts';
import { availableToInvoice } from './receipts.service.ts';
import { SettlementContext, grniShare } from './settlement-context.ts';

@Injectable()
export class ReturnsService {
  constructor(
    private readonly ctx: SettlementContext,
    private readonly stock: InventoryEngine,
  ) {}
  private rows(tx: TransactionContext, orgId: string, id: string) {
    return tx
      .select()
      .from(lines)
      .where(and(eq(lines.orgId, orgId), eq(lines.purchaseReturnId, id)))
      .orderBy(asc(lines.lineNo));
  }
  async present(tx: TransactionContext, auth: OrgAuthContext, id: string): Promise<PurchaseReturn> {
    const doc = await this.ctx.purchaseReturn(tx, auth, id);
    const vendor = await this.ctx.repository.vendor(tx, auth.organizationId, doc.vendorId);
    const receipt = await this.ctx.receipts.header(tx, auth, doc.goodsReceiptId);
    const rows = await this.rows(tx, auth.organizationId, id);
    const source = await this.ctx.sources(tx, auth, rows),
      costs = auth.permissions.has('inventory.cost.read');
    return {
      id,
      documentNumber: doc.documentNumber,
      vendorId: doc.vendorId,
      vendorName: vendor.name,
      branchId: doc.branchId,
      goodsReceiptId: doc.goodsReceiptId,
      goodsReceiptNumber: receipt.documentNumber!,
      businessDate: doc.businessDate,
      status: doc.status as PurchaseReturn['status'],
      reason: doc.reason,
      notes: doc.notes,
      creditTotal: doc.creditTotal,
      journalEntryId: doc.journalEntryId,
      createdAt: doc.createdAt.toISOString(),
      version: doc.version,
      lines: rows.map((l) => {
        const s = source.get(l.goodsReceiptLineId)!;
        return {
          id: l.id,
          lineNo: l.lineNo,
          goodsReceiptLineId: l.goodsReceiptLineId,
          variantId: l.variantId,
          sku: s.sku,
          description: s.line.description,
          unitCode: s.unitCode,
          unitPrice: s.line.unitPrice,
          discount: s.line.discount,
          taxAmount: s.line.taxAmount,
          quantity: l.quantity,
          unbilledQuantity: l.unbilledQuantity,
          billedQuantity: l.billedQuantity,
          carryingValue: costs ? l.carryingValue : null,
          grniRelief: costs ? l.grniRelief : null,
          creditNet: l.creditNet,
          creditTax: l.creditTax,
          priceVariance: costs ? l.priceVariance : null,
        };
      }),
    };
  }
  get(auth: OrgAuthContext, id: string) {
    return this.ctx.uow.run((tx) => this.present(tx, auth, id), {
      isolationLevel: 'repeatable read',
    });
  }
  save(auth: OrgAuthContext, input: SavePurchaseReturnRequest, id?: string) {
    return this.ctx.uow.run(async (tx) => {
      const orgId = auth.organizationId;
      if (id) assertDraft(await this.ctx.purchaseReturn(tx, auth, id, true), input.version);
      const receipt = await this.ctx.receipts.header(tx, auth, input.goodsReceiptId);
      if (receipt.status !== 'POSTED' || receipt.businessDate > input.businessDate)
        throw AppError.unprocessable(
          'INVALID_RETURN_RECEIPT',
          'Select a posted receipt dated on or before the return.',
        );
      if (!input.reason.trim())
        throw AppError.unprocessable('REASON_REQUIRED', 'Enter a return reason.');
      const sources = await this.ctx.sources(tx, auth, input.lines);
      const rows = input.lines.map((l, i) => {
        const { line } = sources.get(l.goodsReceiptLineId)!;
        if (line.goodsReceiptId !== receipt.id)
          throw AppError.unprocessable(
            'RETURN_RECEIPT_MISMATCH',
            'All lines must belong to the selected receipt.',
          );
        positiveBaseQuantity(l.quantity, line.unitFactor);
        if (
          decimal(line.acceptedQuantity)
            .minus(line.returnedUnbilledQuantity)
            .minus(line.returnedBilledQuantity)
            .lt(l.quantity)
        )
          throw AppError.unprocessable(
            'RETURN_EXCEEDS_RECEIPT',
            'Return quantity exceeds the outstanding accepted quantity.',
          );
        return {
          orgId,
          lineNo: i + 1,
          goodsReceiptLineId: line.id,
          variantId: line.variantId,
          quantity: l.quantity,
        };
      });
      const values = {
        orgId,
        branchId: receipt.branchId,
        vendorId: receipt.vendorId,
        goodsReceiptId: receipt.id,
        businessDate: input.businessDate,
        reason: input.reason.trim(),
        notes: input.notes ?? null,
      };
      const [doc] = id
        ? await tx
            .update(returns)
            .set({ ...values, version: input.version! + 1, updatedAt: new Date() })
            .where(scoped(returns, auth, id))
            .returning()
        : await tx
            .insert(returns)
            .values({ ...values, createdBy: auth.userId })
            .returning();
      if (id)
        await tx.delete(lines).where(and(eq(lines.orgId, orgId), eq(lines.purchaseReturnId, id)));
      await tx.insert(lines).values(rows.map((l) => ({ ...l, purchaseReturnId: doc!.id })));
      await this.ctx.event(tx, auth, 'purchase_return', doc!.id, id ? 'updated' : 'created');
      return this.present(tx, auth, doc!.id);
    });
  }
  cancel(auth: OrgAuthContext, id: string, version: number) {
    return this.ctx.uow.run(async (tx) => {
      assertDraft(await this.ctx.purchaseReturn(tx, auth, id, true), version);
      await tx
        .update(returns)
        .set({ status: 'CANCELLED', version: version + 1, updatedAt: new Date() })
        .where(scoped(returns, auth, id));
      await this.ctx.event(tx, auth, 'purchase_return', id, 'cancelled');
      return this.present(tx, auth, id);
    });
  }
  private async credit(
    tx: TransactionContext,
    auth: OrgAuthContext,
    date: string,
    sourceId: string,
    quantity: InstanceType<typeof ExactDecimal>,
    precision: number,
    rounding: RoundingMode,
  ) {
    let remaining = quantity,
      net = decimal(0),
      recoverable = decimal(0),
      nonRecoverable = decimal(0);
    if (remaining.isPositive() && !remaining.isZero()) {
      const matches = await tx
        .select({ line: purchaseInvoiceLines })
        .from(purchaseInvoiceLines)
        .innerJoin(
          purchaseInvoices,
          and(
            eq(purchaseInvoices.orgId, purchaseInvoiceLines.orgId),
            eq(purchaseInvoices.id, purchaseInvoiceLines.purchaseInvoiceId),
          ),
        )
        .where(
          and(
            scoped(purchaseInvoices, auth),
            eq(purchaseInvoices.status, 'POSTED'),
            lte(purchaseInvoices.businessDate, date),
            eq(purchaseInvoiceLines.goodsReceiptLineId, sourceId),
          ),
        )
        .orderBy(
          asc(purchaseInvoices.businessDate),
          asc(purchaseInvoices.postedAt),
          asc(purchaseInvoiceLines.id),
        )
        .for('update', { of: purchaseInvoiceLines });
      const mode =
        rounding === 'HALF_UP' ? ExactDecimal.ROUND_HALF_UP : ExactDecimal.ROUND_HALF_EVEN;
      for (const { line } of matches) {
        const before = decimal(line.creditedQuantity),
          take = ExactDecimal.min(remaining, decimal(line.quantity).minus(before));
        if (take.isZero()) continue;
        const after = before.plus(take);
        const share = (value: string) =>
          decimal(value)
            .times(after)
            .div(line.quantity)
            .toDecimalPlaces(precision, mode)
            .minus(
              decimal(value).times(before).div(line.quantity).toDecimalPlaces(precision, mode),
            );
        net = net.plus(share(line.netAmount!));
        recoverable = recoverable.plus(share(line.recoverableTax!));
        nonRecoverable = nonRecoverable.plus(share(line.nonRecoverableTax!));
        await tx
          .update(purchaseInvoiceLines)
          .set({ creditedQuantity: after.toFixed() })
          .where(
            and(
              eq(purchaseInvoiceLines.orgId, auth.organizationId),
              eq(purchaseInvoiceLines.id, line.id),
            ),
          );
        remaining = remaining.minus(take);
        if (remaining.isZero()) break;
      }
    }
    if (!remaining.isZero())
      throw AppError.conflict(
        'RETURN_EXCEEDS_RECEIPT',
        'Insufficient uncredited quantity on this business date.',
      );
    return {
      net,
      recoverable,
      tax: recoverable.plus(nonRecoverable),
      gross: net.plus(recoverable).plus(nonRecoverable),
    };
  }
  post(auth: OrgAuthContext, id: string, version: number, key: string) {
    const orgId = auth.organizationId;
    return this.ctx.idem.execute(
      {
        orgId,
        operationId: 'postPurchaseReturn',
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
        const doc = await this.ctx.purchaseReturn(tx, auth, id, true);
        assertDraft(doc, version);
        await this.ctx.posting.assertPostingDate(tx, orgId, doc.businessDate, auth);
        const settings = await this.ctx.settings.get(tx, orgId, true);
        const rows = await this.rows(tx, orgId, id),
          sources = await this.ctx.sources(tx, auth, rows, true);
        const documentNumber = await this.ctx.numbering.next(tx, {
          orgId,
          documentType: 'PURCHASE_RETURN',
          prefix: 'PRET',
          periodKey: doc.businessDate.slice(0, 4),
        });
        let grni = decimal(0),
          creditTotal = decimal(0),
          inputTax = decimal(0),
          stockTotal = decimal(0),
          variance = decimal(0);
        for (const l of rows.sort(
          (a, b) => a.variantId.localeCompare(b.variantId) || a.lineNo - b.lineNo,
        )) {
          const { receipt, line: s } = sources.get(l.goodsReceiptLineId)!;
          const qty = decimal(l.quantity),
            unbilled = ExactDecimal.min(qty, availableToInvoice(s)),
            billed = qty.minus(unbilled);
          const relief = unbilled.isZero()
            ? decimal(0)
            : grniShare(s, unbilled.toFixed(), settings.currencyMinorUnits, settings.roundingMode);
          const credit = await this.credit(
            tx,
            auth,
            doc.businessDate,
            s.id,
            billed,
            settings.currencyMinorUnits,
            settings.roundingMode,
          );
          const carrying = await this.stock.issue(tx, orgId, {
            warehouseId: receipt.warehouseId,
            variantId: l.variantId,
            lot: s.lotId,
            movementType: 'PURCHASE_RETURN',
            quantity: positiveBaseQuantity(l.quantity, s.unitFactor),
            minorUnits: settings.currencyMinorUnits,
            rounding: settings.roundingMode,
            sourceType: 'purchase_return',
            sourceId: id,
            sourceLineId: l.id,
            documentNumber,
            businessDate: doc.businessDate,
            userId: auth.userId,
          });
          const difference = carrying.value
            .plus(credit.recoverable)
            .minus(relief)
            .minus(credit.gross);
          await tx
            .update(goodsReceiptLines)
            .set({
              returnedUnbilledQuantity: decimal(s.returnedUnbilledQuantity)
                .plus(unbilled)
                .toFixed(),
              returnedBilledQuantity: decimal(s.returnedBilledQuantity).plus(billed).toFixed(),
              grniRelievedValue: decimal(s.grniRelievedValue).plus(relief).toFixed(),
            })
            .where(and(eq(goodsReceiptLines.orgId, orgId), eq(goodsReceiptLines.id, s.id)));
          await tx
            .update(lines)
            .set({
              unbilledQuantity: unbilled.toFixed(),
              billedQuantity: billed.toFixed(),
              carryingValue: carrying.value.toFixed(),
              grniRelief: relief.toFixed(),
              creditNet: credit.net.toFixed(),
              creditTax: credit.tax.toFixed(),
              priceVariance: difference.toFixed(),
            })
            .where(and(eq(lines.orgId, orgId), eq(lines.id, l.id)));
          grni = grni.plus(relief);
          creditTotal = creditTotal.plus(credit.gross);
          inputTax = inputTax.plus(credit.recoverable);
          stockTotal = stockTotal.plus(carrying.value);
          variance = variance.plus(difference);
        }
        const amounts = [
          { mappingKey: 'GRNI', amount: grni },
          { mappingKey: 'ACCOUNTS_PAYABLE', amount: creditTotal, partyId: doc.vendorId },
          { mappingKey: 'INPUT_TAX', amount: inputTax.negated() },
          { mappingKey: 'INVENTORY', amount: stockTotal.negated() },
          { mappingKey: 'PURCHASE_PRICE_VARIANCE', amount: variance },
        ];
        const journal = amounts.some((l) => !l.amount.isZero())
          ? await this.ctx.posting.postSystem(
              tx,
              orgId,
              {
                businessDate: doc.businessDate,
                description: documentNumber,
                branchId: doc.branchId,
                sourceType: 'purchase_return',
                sourceId: id,
                sourceEvent: 'POST',
                lines: amounts,
              },
              auth,
            )
          : null;
        if (!creditTotal.isZero())
          await this.ctx.openItems.record(tx, orgId, {
            kind: 'AP',
            partyId: doc.vendorId,
            branchId: doc.branchId,
            sourceType: 'purchase_return',
            sourceId: id,
            documentNumber,
            journalEntryId: journal!.entry.id,
            documentDate: doc.businessDate,
            dueDate: doc.businessDate,
            originalAmount: creditTotal.negated().toFixed(),
          });
        await tx
          .update(returns)
          .set({
            status: 'POSTED',
            version: version + 1,
            updatedAt: new Date(),
            postedAt: new Date(),
            postedBy: auth.userId,
            creditTotal: creditTotal.toFixed(),
            documentNumber,
            journalEntryId: journal?.entry.id ?? null,
          })
          .where(scoped(returns, auth, id));
        await this.ctx.event(tx, auth, 'purchase_return', id, 'posted');
        return this.present(tx, auth, id);
      },
    );
  }
}
