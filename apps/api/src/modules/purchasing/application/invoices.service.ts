import { Injectable } from '@nestjs/common';
import type { PurchaseInvoice, SavePurchaseInvoiceRequest } from '@erp/contracts';
import {
  purchaseInvoices as invoices,
  purchaseInvoiceLines as lines,
  goodsReceiptLines,
  type TransactionContext,
} from '@erp/db';
import { ExactDecimal } from '@erp/domain';
import { and, asc, eq } from 'drizzle-orm';
import { PG, isPgError } from '../../../core/db/pg-errors.ts';
import { AppError } from '../../../core/errors/app-error.ts';
import type { OrgAuthContext } from '../../../core/security/auth-context.ts';
import { TaxService } from '../../tax/public.ts';
import { scoped } from '../infrastructure/purchasing.repository.ts';
import { assertDraft, decimal, positiveBaseQuantity } from './purchase-context.ts';
import { availableToInvoice } from './receipts.service.ts';
import { SettlementContext, grniShare } from './settlement-context.ts';

@Injectable()
export class InvoicesService {
  constructor(
    private readonly ctx: SettlementContext,
    private readonly tax: TaxService,
  ) {}
  private rows(tx: TransactionContext, orgId: string, id: string) {
    return tx
      .select()
      .from(lines)
      .where(and(eq(lines.orgId, orgId), eq(lines.purchaseInvoiceId, id)))
      .orderBy(asc(lines.lineNo));
  }
  async present(
    tx: TransactionContext,
    auth: OrgAuthContext,
    id: string,
  ): Promise<PurchaseInvoice> {
    const doc = await this.ctx.invoice(tx, auth, id);
    const vendor = await this.ctx.repository.vendor(tx, auth.organizationId, doc.vendorId);
    const rows = await this.rows(tx, auth.organizationId, id);
    const source = await this.ctx.sources(tx, auth, rows);
    const costs = auth.permissions.has('inventory.cost.read');
    return {
      id,
      documentNumber: doc.documentNumber,
      vendorId: doc.vendorId,
      vendorName: vendor.name,
      branchId: doc.branchId,
      supplierInvoiceNumber: doc.supplierInvoiceNumber,
      businessDate: doc.businessDate,
      dueDate: doc.dueDate,
      status: doc.status as PurchaseInvoice['status'],
      reference: doc.reference,
      notes: doc.notes,
      currency: doc.currency,
      netTotal: doc.netTotal,
      taxTotal: doc.taxTotal,
      grossTotal: doc.grossTotal,
      journalEntryId: doc.journalEntryId,
      createdAt: doc.createdAt.toISOString(),
      version: doc.version,
      lines: rows.map((l) => {
        const s = source.get(l.goodsReceiptLineId)!;
        return {
          id: l.id,
          lineNo: l.lineNo,
          goodsReceiptLineId: l.goodsReceiptLineId,
          goodsReceiptNumber: s.receipt.documentNumber!,
          variantId: l.variantId,
          sku: s.sku,
          description: l.description,
          quantity: l.quantity,
          unitPrice: l.unitPrice,
          discount: l.discount,
          taxGroupId: l.taxGroupId,
          taxAmount: l.taxAmount,
          netAmount: l.netAmount,
          recoverableTax: l.recoverableTax,
          nonRecoverableTax: l.nonRecoverableTax,
          grossAmount: l.grossAmount,
          grniRelief: costs ? l.grniRelief : null,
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
  async save(auth: OrgAuthContext, input: SavePurchaseInvoiceRequest, id?: string) {
    try {
      return await this.ctx.uow.run(async (tx) => {
        const orgId = auth.organizationId;
        if (id) assertDraft(await this.ctx.invoice(tx, auth, id, true), input.version);
        const vendor = await this.ctx.repository.vendor(tx, orgId, input.vendorId);
        if (vendor.status !== 'ACTIVE')
          throw AppError.unprocessable('VENDOR_INACTIVE', 'The vendor is inactive.');
        const sources = await this.ctx.sources(tx, auth, input.lines);
        const branchId = sources.get(input.lines[0]!.goodsReceiptLineId)!.receipt.branchId;
        const minorUnits = (await this.ctx.settings.get(tx, orgId)).currencyMinorUnits;
        const rows = input.lines.map((l, i) => {
          const { receipt, line } = sources.get(l.goodsReceiptLineId)!;
          if (
            receipt.vendorId !== input.vendorId ||
            receipt.branchId !== branchId ||
            receipt.businessDate > input.businessDate
          )
            throw AppError.unprocessable(
              'INVOICE_RECEIPT_MISMATCH',
              'Select receipts for the same vendor and branch, dated on or before the invoice.',
            );
          positiveBaseQuantity(l.quantity, line.unitFactor);
          if (availableToInvoice(line).lt(l.quantity))
            throw AppError.unprocessable(
              'QUANTITY_ALREADY_MATCHED',
              'Quantity exceeds the unmatched receipt balance.',
            );
          if (decimal(l.discount ?? '0').gt(l.unitPrice))
            throw AppError.unprocessable(
              'DISCOUNT_EXCEEDS_AMOUNT',
              'Discount per unit exceeds the invoice price.',
            );
          return {
            orgId,
            lineNo: i + 1,
            goodsReceiptLineId: line.id,
            variantId: line.variantId,
            description: line.description,
            quantity: l.quantity,
            unitPrice: l.unitPrice,
            discount: l.discount ?? '0',
            taxGroupId: l.taxGroupId === undefined ? line.taxGroupId : l.taxGroupId,
            // Typed receipt tax follows the invoiced share of the received quantity.
            taxAmount:
              line.taxAmount == null
                ? null
                : decimal(line.taxAmount)
                    .times(l.quantity)
                    .div(line.receivedQuantity)
                    .toDecimalPlaces(minorUnits, ExactDecimal.ROUND_HALF_UP)
                    .toFixed(),
          };
        });
        const date = new Date(input.businessDate + 'T00:00:00Z');
        date.setUTCDate(date.getUTCDate() + (vendor.days ?? 0));
        const dueDate = input.dueDate ?? date.toISOString().slice(0, 10);
        if (dueDate < input.businessDate)
          throw AppError.unprocessable('INVALID_DUE_DATE', 'Due date precedes the invoice date.');
        const number = input.supplierInvoiceNumber.trim();
        if (!number)
          throw AppError.unprocessable(
            'INVALID_SUPPLIER_NUMBER',
            'Enter the supplier invoice number.',
          );
        const values = {
          orgId,
          vendorId: input.vendorId,
          branchId,
          businessDate: input.businessDate,
          dueDate,
          currency: (await this.ctx.settings.get(tx, orgId)).baseCurrency,
          reference: input.reference ?? null,
          notes: input.notes ?? null,
          supplierInvoiceNumber: number,
          supplierInvoiceNumberNormalized: number.replace(/\s+/g, '').toUpperCase(),
        };
        const [doc] = id
          ? await tx
              .update(invoices)
              .set({ ...values, updatedAt: new Date(), version: input.version! + 1 })
              .where(scoped(invoices, auth, id))
              .returning()
          : await tx
              .insert(invoices)
              .values({ ...values, createdBy: auth.userId })
              .returning();
        if (id)
          await tx
            .delete(lines)
            .where(and(eq(lines.orgId, orgId), eq(lines.purchaseInvoiceId, id)));
        await tx.insert(lines).values(rows.map((l) => ({ ...l, purchaseInvoiceId: doc!.id })));
        await this.ctx.event(tx, auth, 'purchase_invoice', doc!.id, id ? 'updated' : 'created');
        return this.present(tx, auth, doc!.id);
      });
    } catch (error) {
      if (isPgError(error, PG.uniqueViolation, 'purchase_invoices_supplier_number_uq'))
        throw AppError.conflict(
          'DUPLICATE_SUPPLIER_INVOICE',
          'This vendor invoice number is already in use.',
        );
      if (isPgError(error, PG.foreignKeyViolation, 'purchase_invoice_lines_tax_fk'))
        throw AppError.unprocessable('TAX_GROUP_NOT_FOUND', 'Select an organization tax group.');
      throw error;
    }
  }
  cancel(auth: OrgAuthContext, id: string, version: number) {
    return this.ctx.uow.run(async (tx) => {
      assertDraft(await this.ctx.invoice(tx, auth, id, true), version);
      await tx
        .update(invoices)
        .set({ status: 'CANCELLED', version: version + 1, updatedAt: new Date() })
        .where(scoped(invoices, auth, id));
      await this.ctx.event(tx, auth, 'purchase_invoice', id, 'cancelled');
      return this.present(tx, auth, id);
    });
  }
  post(auth: OrgAuthContext, id: string, version: number, key: string) {
    const orgId = auth.organizationId;
    return this.ctx.idem.execute(
      {
        orgId,
        operationId: 'postPurchaseInvoice',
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
        const doc = await this.ctx.invoice(tx, auth, id, true);
        assertDraft(doc, version);
        await this.ctx.posting.assertPostingDate(tx, orgId, doc.businessDate, auth);
        const settings = await this.ctx.settings.get(tx, orgId, true);
        const rows = await this.rows(tx, orgId, id);
        const sources = await this.ctx.sources(tx, auth, rows, true);
        const quote = await this.tax.quoteWith(tx, orgId, {
          businessDate: doc.businessDate,
          transactionType: 'PURCHASE',
          lines: rows.map((l) => ({
            variantId: l.variantId,
            taxGroupId: l.taxGroupId,
            quantity: l.quantity,
            unitPrice: l.unitPrice,
            discount: decimal(l.discount).times(l.quantity).toFixed(),
            referenceUnitFactor: sources.get(l.goodsReceiptLineId)!.line.unitFactor,
          })),
        });
        let grni = decimal(0),
          variance = decimal(0),
          inputTax = decimal(0),
          netTotal = decimal(0),
          taxTotal = decimal(0),
          grossTotal = decimal(0);
        for (const [i, l] of rows.entries()) {
          const source = sources.get(l.goodsReceiptLineId)!.line;
          if (availableToInvoice(source).lt(l.quantity))
            throw AppError.conflict(
              'QUANTITY_ALREADY_MATCHED',
              'Another document consumed this receipt quantity.',
            );
          const relief = grniShare(
            source,
            l.quantity,
            settings.currencyMinorUnits,
            settings.roundingMode,
          );
          // Typed tax (carried from the receipt) is all claimable input tax; otherwise the tax
          // engine decides what is recoverable and what is capitalized.
          const q = quote.lines[i]!,
            typed = l.taxAmount == null ? null : decimal(l.taxAmount),
            capitalizable = typed ? decimal(q.net) : decimal(q.capitalizableCost),
            lineTax = typed ?? decimal(q.taxTotal),
            gross = typed ? decimal(q.net).plus(typed) : decimal(q.gross),
            recoverable = gross.minus(capitalizable),
            difference = capitalizable.minus(relief);
          await tx
            .update(goodsReceiptLines)
            .set({
              invoicedQuantity: decimal(source.invoicedQuantity).plus(l.quantity).toFixed(),
              grniRelievedValue: decimal(source.grniRelievedValue).plus(relief).toFixed(),
            })
            .where(and(eq(goodsReceiptLines.orgId, orgId), eq(goodsReceiptLines.id, source.id)));
          await tx
            .update(lines)
            .set({
              netAmount: q.net,
              recoverableTax: recoverable.toFixed(),
              nonRecoverableTax: lineTax.minus(recoverable).toFixed(),
              grossAmount: gross.toFixed(),
              grniRelief: relief.toFixed(),
              priceVariance: difference.toFixed(),
              taxSnapshot: q,
            })
            .where(and(eq(lines.orgId, orgId), eq(lines.id, l.id)));
          grni = grni.plus(relief);
          variance = variance.plus(difference);
          inputTax = inputTax.plus(recoverable);
          netTotal = netTotal.plus(q.net);
          taxTotal = taxTotal.plus(lineTax);
          grossTotal = grossTotal.plus(gross);
        }
        const documentNumber = await this.ctx.numbering.next(tx, {
          orgId,
          documentType: 'PURCHASE_INVOICE',
          prefix: 'PINV',
          periodKey: doc.businessDate.slice(0, 4),
        });
        const amounts = [
          { mappingKey: 'GRNI', amount: grni },
          { mappingKey: 'INPUT_TAX', amount: inputTax },
          { mappingKey: 'PURCHASE_PRICE_VARIANCE', amount: variance },
          {
            mappingKey: 'ACCOUNTS_PAYABLE',
            amount: grossTotal.negated(),
            partyId: doc.vendorId,
          },
        ];
        const journal = amounts.some((l) => !l.amount.isZero())
          ? await this.ctx.posting.postSystem(
              tx,
              orgId,
              {
                businessDate: doc.businessDate,
                description: documentNumber,
                branchId: doc.branchId,
                sourceType: 'purchase_invoice',
                sourceId: id,
                sourceEvent: 'POST',
                lines: amounts,
              },
              auth,
            )
          : null;
        if (!grossTotal.isZero())
          await this.ctx.openItems.record(tx, orgId, {
            kind: 'AP',
            partyId: doc.vendorId,
            branchId: doc.branchId,
            sourceType: 'purchase_invoice',
            sourceId: id,
            documentNumber,
            reference: doc.supplierInvoiceNumber,
            journalEntryId: journal!.entry.id,
            documentDate: doc.businessDate,
            dueDate: doc.dueDate,
            originalAmount: grossTotal.toFixed(),
          });
        await tx
          .update(invoices)
          .set({
            status: 'POSTED',
            postedBy: auth.userId,
            postedAt: new Date(),
            updatedAt: new Date(),
            version: version + 1,
            documentNumber,
            journalEntryId: journal?.entry.id ?? null,
            netTotal: netTotal.toFixed(),
            taxTotal: taxTotal.toFixed(),
            grossTotal: grossTotal.toFixed(),
          })
          .where(scoped(invoices, auth, id));
        await this.ctx.event(tx, auth, 'purchase_invoice', id, 'posted');
        return this.present(tx, auth, id);
      },
    );
  }
}
