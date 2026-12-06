import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { CreateSalesReturnRequest, VoidSalesInvoiceRequest, PosQuoteRequest, PosQuote, SalesInvoice } from '@erp/contracts';
import { newId, type TransactionContext } from '@erp/db';
import { ExactDecimal, splitValue } from '@erp/domain';
import { UnitOfWork } from '../../../core/db/unit-of-work.ts';
import { isPgError, PG } from '../../../core/db/pg-errors.ts';
import { AppError } from '../../../core/errors/app-error.ts';
import { AuditService } from '../../../core/platform/audit.service.ts';
import { canonicalJson, IdempotencyService } from '../../../core/platform/idempotency.service.ts';
import { NumberingService } from '../../../core/platform/numbering.service.ts';
import type { OrgAuthContext } from '../../../core/security/auth-context.ts';
import {
  businessToday,
  TenantSettingsService,
} from '../../../core/tenancy/tenant-settings.service.ts';
import { OpenItemsService, PostingService } from '../../accounting/public.ts';
import { InventoryContext, InventoryEngine } from '../../inventory/public.ts';
import { CommissionsService } from '../../commissions/public.ts';
import { PartiesService } from '../../parties/public.ts';
import { SalesRepository } from '../infrastructure/sales.repository.ts';
import { saleCommandId } from './back-office-sales.service.ts';
import { SalesReadService } from './sales-read.service.ts';
import { TENDER_ACCOUNT, validateTenders, type TenderMethod } from './sales-posting.service.ts';

type D = InstanceType<typeof ExactDecimal>;
const d = (v: string | number) => new ExactDecimal(v);
const sum = (values: D[]) => values.reduce((s, v) => s.plus(v), d(0));
type Allocation = { lotId: string | null; quantity: string; value: string; returned: string };
/** Cumulative rounding guarantees the last return consumes the exact original remainder. */
export function returnSlice(
  original: string,
  already: string,
  totalQty: string,
  cumulative: D,
  minor: number,
  mode: 'HALF_UP' | 'HALF_EVEN',
) {
  return d(original)
    .times(cumulative)
    .div(totalQty)
    .toDecimalPlaces(
      minor,
      mode === 'HALF_EVEN' ? ExactDecimal.ROUND_HALF_EVEN : ExactDecimal.ROUND_HALF_UP,
    )
    .minus(already);
}

@Injectable()
export class SalesReturnsService {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly repo: SalesRepository,
    private readonly read: SalesReadService,
    private readonly tenant: TenantSettingsService,
    private readonly idem: IdempotencyService,
    private readonly numbering: NumberingService,
    private readonly posting: PostingService,
    private readonly openItems: OpenItemsService,
    private readonly inventory: InventoryContext,
    private readonly engine: InventoryEngine,
    private readonly parties: PartiesService,
    private readonly audit: AuditService,
    private readonly commissions: CommissionsService,
  ) {}
  /** Posted void: a linked full reversal of every remaining line (restocked), never an edit. */
  async voidInvoice(
    auth: OrgAuthContext,
    invoiceId: string,
    input: VoidSalesInvoiceRequest,
    key: string,
  ) {
    const orgId = auth.organizationId;
    if (!(await this.repo.getInvoice(this.uow.db, orgId, invoiceId, auth.branchId))) {
      const ret = await this.repo.getReturn(this.uow.db, orgId, invoiceId, auth.branchId);
      if (!ret?.ret.receiptSnapshot) throw AppError.notFound('Sales invoice');
      if (key !== input.clientCommandId)
        throw AppError.unprocessable('COMMAND_KEY_MISMATCH', 'Use the same UUID for clientCommandId and Idempotency-Key.');
      const id = saleCommandId(orgId, 'voidSalesInvoice', input.clientCommandId);
      await this.idem.execute({ orgId, actorUserId: auth.userId, operationId: 'voidSalesInvoice', key,
        request: { ...input, invoiceId, cancelReturn: true } },
        (tx) => this.cancelStandaloneReturn(tx, auth, invoiceId, input, id));
      // The original credit note remains posted and references its compensating receipt.
      return this.read.salesReturn(auth, invoiceId);
    }
    return this.create(auth, { ...input, invoiceId, lines: [] }, key, 'VOID');
  }

  /** Cancel a standalone warehouse cash return with a positive, immutable compensation receipt.
   * Keep original refund and inventory movements; issue the returned stock at today's weighted
   * average, reverse the original revenue/tax/refund, and use the unique exchange link to prevent
   * duplicate cancellation. RC numbers are reserved exclusively for this operation.
   * Linked returns require original-line/lot/commission reconciliation and are deliberately rejected.
   */
  private async cancelStandaloneReturn(tx: TransactionContext, auth: OrgAuthContext, returnId: string,
    input: VoidSalesInvoiceRequest, id: string) {
    const orgId = auth.organizationId;
    if (!auth.permissions.has('sales.void') || !auth.permissions.has('sales.return'))
      throw new AppError(403, 'PERMISSION_DENIED', 'Forbidden', 'Sales void and return permissions are required.');
    if (!(await this.repo.lockReturn(tx, orgId, returnId, auth.branchId))) throw AppError.notFound('Sales return');
    const row = await this.repo.getReturn(tx, orgId, returnId, auth.branchId);
    if (!row) throw AppError.notFound('Sales return');
    const ret = row.ret, receipt = ret.receiptSnapshot as SalesInvoice | null;
    if (row.exchange) throw AppError.conflict('ALREADY_REVERSED', 'This return already has a cancellation or exchange receipt.');
    if (!receipt || ret.kind !== 'RETURN' || ret.invoiceId || ret.shiftId || receipt.channel !== 'POS' ||
        !d(ret.arReduction).isZero() || !d(ret.customerCredit).isZero() || !d(ret.refundTotal).eq(ret.grossTotal) ||
        !row.tenders.length || row.tenders.some((t) => t.method !== 'CASH'))
      throw AppError.unprocessable('RETURN_CANCELLATION_UNSUPPORTED', 'Only standalone, fully cash-refunded POS returns can be cancelled here.');
    if (input.shiftId || input.refunds?.length || input.reason.trim().length < 3)
      throw AppError.unprocessable('INVALID_RETURN_CANCELLATION', 'Confirm the cash recovery and enter a cancellation reason; no additional refund is allowed.');
    const settings = await this.tenant.get(tx, orgId, true);
    const date = businessToday(settings.timezone);
    if ((input.businessDate && input.businessDate !== date) || date < ret.businessDate)
      throw AppError.unprocessable('INVALID_BUSINESS_DATE', 'Cancel on the current business date only.');
    await this.inventory.warehouse(tx, auth, ret.warehouseId);
    await this.posting.assertPostingDate(tx, orgId, date, auth);
    await this.parties.customerForSale(tx, orgId, ret.customerId, true);
    const movements = await this.repo.returnStockMovements(tx, orgId, returnId);
    // Restrict this path to the original non-lot stock items. Never infer stock from a price or a zero cost.
    const prepared = row.lines.map(({ line }) => {
      const original = receipt.lines.find((l) => l.id === line.id);
      const snapshot = line.receiptLine as { unitFactor?: string; taxSnapshot?: unknown } | null;
      const parts = movements.filter((m) => m.sourceLineId === line.id);
      if (!original || !snapshot?.unitFactor || !snapshot.taxSnapshot || !line.restock ||
          parts.length !== 1 || parts[0]!.lotId !== null || parts[0]!.warehouseId !== ret.warehouseId ||
          parts[0]!.variantId !== line.variantId || !d(parts[0]!.quantity).eq(line.baseQuantity))
        throw AppError.unprocessable('RETURN_CANCELLATION_UNSUPPORTED', 'Cancellation requires the original non-lot stock receipt for each item.');
      return { line, original, snapshot, id: newId() };
    });
    const documentNumber = await this.numbering.next(tx, { orgId, documentType: 'POS_RETURN_CANCELLATION',
      prefix: 'RC', periodKey: date.slice(0, 4) });
    const cost = new Map<string, Awaited<ReturnType<InventoryEngine['issue']>>>();
    for (const p of [...prepared].sort((a,b) => a.line.variantId.localeCompare(b.line.variantId) || a.line.id.localeCompare(b.line.id))) {
      cost.set(p.id, await this.engine.issue(tx, orgId, { sourceType: 'sales_invoice', sourceId: id,
        sourceLineId: p.id, documentNumber, businessDate: date, userId: auth.userId, warehouseId: ret.warehouseId,
        variantId: p.line.variantId, movementType: 'SALE_ISSUE', quantity: d(p.line.baseQuantity), lot: null,
        minorUnits: settings.currencyMinorUnits, rounding: settings.roundingMode }));
    }
    const cogs = sum([...cost.values()].map((v) => v.value)), gross = d(ret.grossTotal);
    const reason = input.reason.trim();
    const journal = await this.posting.postSystem(tx, orgId, { businessDate: date, branchId: ret.branchId,
      sourceType: 'sales_invoice', sourceId: id, sourceEvent: 'POSTED', description: `${documentNumber}: cancellation of ${ret.documentNumber}`,
      lines: [
        { mappingKey: 'SALES_RETURNS', amount: d(ret.netTotal).negated() },
        { mappingKey: 'OUTPUT_TAX', amount: d(ret.taxTotal).negated() },
        { mappingKey: 'CASH_ON_HAND', amount: gross },
        { mappingKey: 'ACCOUNTS_RECEIVABLE', partyId: ret.customerId, amount: gross },
        { mappingKey: 'ACCOUNTS_RECEIVABLE', partyId: ret.customerId, amount: gross.negated() },
        { mappingKey: 'INVENTORY', amount: cogs.negated() },
        { mappingKey: 'COST_OF_GOODS_SOLD', amount: cogs },
      ] }, auth);
    const abs = (v: string) => d(v).abs().toFixed(6);
    await this.repo.insertInvoice(tx, {
      id, orgId, documentNumber, channel: 'POS', branchId: ret.branchId, warehouseId: ret.warehouseId,
      registerId: null, shiftId: null, customerId: ret.customerId, salespersonUserId: receipt.salespersonUserId,
      exchangeReturnId: returnId, headerSnapshot: receipt.header, businessDate: date, currency: receipt.currency,
      lineAmountTotal: abs(receipt.totals.lineAmount), discountTotal: abs(receipt.totals.discount),
      netTotal: ret.netTotal, taxTotal: ret.taxTotal, grossTotal: ret.grossTotal, paidTotal: ret.grossTotal,
      creditAmount: '0', changeGiven: '0', orderDiscount: sum(prepared.map((p) => d(p.original.orderDiscountShare).abs())).toFixed(6),
      cogsTotal: cogs.toFixed(6), notes: `Cancellation of ${ret.documentNumber}: ${reason}`,
      journalEntryId: journal.entry.id, createdBy: auth.userId,
    }, prepared.map((p) => ({ id: p.id, orgId, invoiceId: id, lineNo: p.line.lineNo,
      variantId: p.line.variantId, sku: p.original.sku, description: p.original.description, productType: 'STOCK',
      unitId: p.original.unitId, unitFactor: p.snapshot.unitFactor!, quantity: p.line.quantity,
      baseQuantity: p.line.baseQuantity, unitPrice: p.original.unitPrice, listPrice: p.original.unitPrice,
      discount: abs(p.original.discount), orderDiscountShare: abs(p.original.orderDiscountShare),
      net: p.line.net, tax: p.line.tax, gross: p.line.gross, cogs: cost.get(p.id)!.value.toFixed(6),
      taxSnapshot: p.snapshot.taxSnapshot as object,
      lotAllocations: cost.get(p.id)!.allocations.map((a) => ({ lotId: a.lotId, quantity: a.quantity.toFixed(6),
        value: a.value.toFixed(6), returned: '0' })),
    })), [{ orgId, documentType: 'SALE', documentId: id, shiftId: null, method: 'CASH', amount: ret.grossTotal,
      tendered: ret.grossTotal, changeGiven: '0', reference: null }]);
    await this.openItems.record(tx, orgId, { kind: 'AR', partyId: ret.customerId, branchId: ret.branchId,
      sourceType: 'sales_invoice', sourceId: id, documentNumber, journalEntryId: journal.entry.id,
      documentDate: date, dueDate: date, originalAmount: ret.grossTotal, settledAmount: ret.grossTotal });
    await this.audit.record(tx, { orgId, branchId: ret.branchId, actorUserId: auth.userId,
      action: 'sales_return.cancelled', entityType: 'sales_return', entityId: returnId,
      correlationId: auth.requestId ?? null, reason, after: { cancellationInvoiceId: id, documentNumber,
        cashRecovered: ret.grossTotal, issuedCost: cogs.toFixed(6) } });
    return { id };
  }

  async create(
    auth: OrgAuthContext,
    input: CreateSalesReturnRequest,
    key: string,
    kind: 'RETURN' | 'VOID' = 'RETURN',
  ) {
    const orgId = auth.organizationId;
    const operationId = kind === 'VOID' ? 'voidSalesInvoice' : 'createSalesReturn';
    if (key !== input.clientCommandId)
      throw AppError.unprocessable(
        'COMMAND_KEY_MISMATCH',
        'Use the same UUID for clientCommandId and Idempotency-Key.',
      );
    if (!(await this.repo.getInvoice(this.uow.db, orgId, input.invoiceId, auth.branchId)))
      throw AppError.notFound('Sales invoice');
    const id = saleCommandId(orgId, operationId, input.clientCommandId);
    await this.idem.execute(
      { orgId, actorUserId: auth.userId, operationId, key, request: input },
      (tx) => this.postLinked(tx, auth, input, id, kind),
    );
    return this.read.salesReturn(auth, id, true);
  }

  /** Quote from the posted invoice, never from today's catalog or stock valuation. */
  async quotePosReturn(tx: TransactionContext, auth: OrgAuthContext, input: PosQuoteRequest,
    warehouseId: string, date: string, lock = false) {
    if (!input.returnMode || !input.returnInvoiceId || !auth.permissions.has('sales.return') || !auth.permissions.has('sales.read'))
      throw AppError.unprocessable('RETURN_INVOICE_REQUIRED', 'Select an original invoice and ensure you have sales read and return permission.');
    const original = await this.repo.getInvoice(tx, auth.organizationId, input.returnInvoiceId, auth.branchId);
    if (!original || original.invoice.channel !== 'POS' || original.invoice.warehouseId !== warehouseId)
      throw AppError.notFound('Original POS invoice in this warehouse');
    const i = original.invoice;
    if (original.voided || i.documentNumber.startsWith('RC-') || d(i.creditAmount).gt(0))
      throw AppError.unprocessable('INVALID_RETURN_INVOICE', 'Voided or credit invoices must be handled in Sales history.');
    if (input.customerId && input.customerId !== i.customerId)
      throw AppError.unprocessable('INVALID_RETURN_CUSTOMER', 'The return must use the original invoice customer.');
    const settings = await this.tenant.get(tx, auth.organizationId);
    const minor = settings.currencyMinorUnits, mode = settings.roundingMode;
    const round = (value: D) => value.toDecimalPlaces(minor, mode === 'HALF_EVEN' ? ExactDecimal.ROUND_HALF_EVEN : ExactDecimal.ROUND_HALF_UP);
    const fmt = (v: D) => v.toFixed(minor);
    const locked = lock ? await this.repo.lockInvoiceLines(tx, auth.organizationId, i.id) : original.lines.map((row) => row.line);
    const seen = new Set<string>();
    const resolved = input.lines.map((line) => {
      const matches = locked.filter((l) => l.variantId === line.variantId && (!line.unitId || l.unitId === line.unitId) && d(l.quantity).gt(l.returnedQuantity));
      if (matches.length !== 1)
        throw AppError.unprocessable('INVALID_RETURN_LINE', 'Product must match one returnable original invoice line. For repeated lines use Sales history.');
      const source = matches[0]!;
      const metadata = original.lines.find((row) => row.line.id === source.id)!;
      const qty = d(line.quantity), previous = d(source.returnedQuantity), cumulative = previous.plus(qty);
      if (seen.has(source.id) || qty.lte(0) || cumulative.gt(source.quantity) || qty.decimalPlaces() > metadata.unitDecimals || qty.times(source.unitFactor).decimalPlaces() > 6)
        throw AppError.unprocessable('RETURN_QUANTITY_EXCEEDED', 'Return quantity exceeds the original remaining quantity or precision.');
      seen.add(source.id);
      const portion = (amount: string) => returnSlice(amount, returnSlice(amount, '0', source.quantity, previous, minor, mode).toFixed(), source.quantity, cumulative, minor, mode);
      const net = returnSlice(source.net, source.returnedNet, source.quantity, cumulative, minor, mode);
      const tax = returnSlice(source.tax, source.returnedTax, source.quantity, cumulative, minor, mode);
      const discount = portion(source.discount), orderDiscount = portion(source.orderDiscountShare);
      return { source, line: { variantId: source.variantId, sku: source.sku, description: source.description,
        unitId: source.unitId, unitCode: metadata.unitCode, quantity: qty.toFixed(), listPrice: source.listPrice ?? source.unitPrice,
        unitPrice: source.unitPrice, discount: fmt(discount), orderDiscountShare: fmt(orderDiscount), net: fmt(net), tax: fmt(tax), gross: fmt(net.plus(tax)), available: null },
        amount: portion(round(d(source.unitPrice).times(source.quantity)).toFixed()),
        command: { invoiceLineId: source.id, quantity: qty.toFixed(), restock: true } };
    });
    const totals = { lineAmount: fmt(sum(resolved.map((l) => l.amount))), discount: fmt(sum(resolved.map((l) => d(l.line.discount).plus(l.line.orderDiscountShare)))),
      net: fmt(sum(resolved.map((l) => d(l.line.net)))), tax: fmt(sum(resolved.map((l) => d(l.line.tax)))), gross: fmt(sum(resolved.map((l) => d(l.line.gross)))) };
    if (d(totals.gross).lte(0)) throw AppError.unprocessable('EMPTY_RETURN', 'Return must have a positive refund value.');
    const lines = resolved.map((l) => l.line);
    const quote: PosQuote = { currency: i.currency, businessDate: date, lines, totals,
      quoteVersion: createHash('sha256').update(canonicalJson({ orgId: auth.organizationId, warehouseId, invoiceId: i.id, date, totals, lines,
        original: resolved.map(({ source }) => [source.id, source.returnedQuantity, source.returnedNet, source.returnedTax, source.returnedCogs]) })).digest('hex') };
    return { quote, lines: resolved.map((l) => l.command), stockVariantIds: [...new Set(resolved.filter((l) => l.source.productType === 'STOCK').map((l) => l.source.variantId))] };
  }

  /** Also called by POS inside its existing idempotency transaction. */
  async postLinked(tx: TransactionContext, auth: OrgAuthContext, input: CreateSalesReturnRequest,
    id: string, kind: 'RETURN' | 'VOID' = 'RETURN', posQuote?: PosQuote) {
    const orgId = auth.organizationId;
    const original = await this.repo.getInvoice(tx, orgId, input.invoiceId, auth.branchId);
    if (!original) throw AppError.notFound('Sales invoice');
    const i = original.invoice;
    if (i.documentNumber.startsWith('RC-')) throw AppError.unprocessable('RETURN_CANCELLATION_IMMUTABLE', 'A cancellation receipt cannot itself be returned or voided.');
    const settings = await this.tenant.get(tx, orgId, true);
    const minor = settings.currencyMinorUnits;
    const today = businessToday(settings.timezone);
    const date = input.businessDate ?? today;
    if (date < i.businessDate || date > today)
      throw AppError.unprocessable(
        'INVALID_BUSINESS_DATE',
        'Return date must be between original sale and today.',
      );
    if (!input.reason.trim())
      throw AppError.unprocessable(
        'RETURN_REASON_REQUIRED',
        'Provide a reason for the return.',
      );
    let shift: Awaited<ReturnType<SalesRepository['openShiftForShare']>> = null;
    if (input.shiftId && i.channel === 'POS' && i.shiftId === null)
      throw AppError.unprocessable(
        'INVALID_RETURN_LOCATION',
        'Register-independent sales must be refunded without a register shift.',
      );
    if (input.shiftId) {
      shift = await this.repo.openShiftForShare(tx, orgId, input.shiftId);
      if (
        !shift ||
        shift.cashierUserId !== auth.userId ||
        shift.branchId !== i.branchId ||
        shift.warehouseId !== i.warehouseId
      )
        throw AppError.notFound('POS shift');
      if (shift.status !== 'OPEN' || shift.businessDate !== today || date !== today)
        throw AppError.conflict('SHIFT_CLOSED', 'Return requires your current open shift.');
    }
    await this.parties.customerForSale(tx, orgId, i.customerId, true);
    await this.posting.assertPostingDate(tx, orgId, date, auth);
    await this.inventory.warehouse(tx, auth, i.warehouseId);
    if (await this.repo.returnExists(tx, orgId, id))
      throw AppError.conflict(
        'IDEMPOTENCY_CONFLICT',
        'This return command already posted. Retrieve the original return.',
      );
    const locked = await this.repo.lockInvoiceLines(tx, orgId, i.id);
    const byId = new Map(locked.map((l) => [l.id, l]));
    const lines =
      kind === 'VOID'
        ? locked
            .filter((l) => d(l.quantity).gt(l.returnedQuantity))
            .map((l) => ({
              invoiceLineId: l.id,
              quantity: d(l.quantity).minus(l.returnedQuantity).toFixed(),
              restock: true,
            }))
        : input.lines;
    if (!lines.length)
      throw AppError.conflict(
        'ALREADY_REVERSED',
        'Every line of this invoice was already returned or voided.',
      );
    if (new Set(lines.map((l) => l.invoiceLineId)).size !== lines.length)
      throw AppError.unprocessable('DUPLICATE_RETURN_LINE', 'Use each invoice line only once.');
    const documentNumber = await this.numbering.next(tx, {
      orgId,
      documentType: kind === 'VOID' ? 'SALES_VOID' : 'SALES_RETURN',
      prefix: kind === 'VOID' ? 'SV' : 'SR',
      periodKey: date.slice(0, 4),
    });
    const prepared = lines.map((line, index) => {
      const source = byId.get(line.invoiceLineId);
      if (!source)
        throw AppError.unprocessable(
          'INVALID_RETURN_LINE',
          'Return line does not belong to the original invoice.',
        );
      const qty = d(line.quantity),
        cumulative = d(source.returnedQuantity).plus(qty),
        base = qty.times(source.unitFactor);
      if (
        qty.lte(0) ||
        cumulative.gt(source.quantity) ||
        qty.decimalPlaces() >
          (original.lines.find((l) => l.line.id === source.id)?.unitDecimals ?? 0) ||
        base.decimalPlaces() > 6
      )
        throw AppError.unprocessable(
          'RETURN_QUANTITY_EXCEEDED',
          'Return quantity exceeds the available original quantity or precision.',
        );
      const slice = (v: string, a: string) =>
        returnSlice(v, a, source.quantity, cumulative, minor, settings.roundingMode);
      const net = slice(source.net, source.returnedNet),
        tax = slice(source.tax, source.returnedTax),
        cogs = slice(source.cogs, source.returnedCogs);
      if (net.lt(0) || tax.lt(0) || cogs.lt(0))
        throw AppError.conflict(
          'RETURN_SNAPSHOT_INVALID',
          'Original return tracking is inconsistent.',
        );
      const allocation = (source.lotAllocations as Allocation[]).map((a) => ({ ...a }));
      let remaining = base;
      const parts: { lotId: string | null; quantity: D }[] = [];
      if (source.productType === 'STOCK') {
        for (const a of allocation) {
          const qty = ExactDecimal.min(remaining, d(a.quantity).minus(a.returned));
          if (qty.gt(0)) {
            parts.push({ lotId: a.lotId, quantity: qty });
            a.returned = d(a.returned).plus(qty).toFixed(6);
            remaining = remaining.minus(qty);
          }
        }
        if (!remaining.isZero())
          throw AppError.conflict(
            'RETURN_SNAPSHOT_INVALID',
            'Original lot allocation does not cover this return.',
          );
      }
      return {
        line,
        source,
        qty,
        cumulative,
        base,
        net,
        tax,
        cogs,
        allocation,
        parts,
        id: newId(),
        index,
      };
    });
    const net = sum(prepared.map((p) => p.net)),
      tax = sum(prepared.map((p) => p.tax)),
      gross = net.plus(tax),
      cogs = sum(prepared.map((p) => p.cogs));
    if (gross.lte(0))
      throw AppError.unprocessable(
        'EMPTY_RETURN',
        'Zero-value returns need a separate authorized stock disposition.',
      );
    const item = await this.openItems.lockBySource(tx, orgId, 'sales_invoice', i.id);
    if (!item) throw AppError.conflict('OPEN_ITEM_MISSING', 'Original receivable is missing.');
    const ar = ExactDecimal.min(
      gross,
      ExactDecimal.max(0, d(item.originalAmount).minus(item.settledAmount)),
    );
    if ((input.refunds ?? []).some((t) => t.tendered != null))
      throw AppError.unprocessable(
        'INVALID_REFUND',
        'Refunds cannot include cash received or change.',
      );
    const { tenders, applied: refund } = validateTenders(
      input.refunds ?? [],
      Boolean(shift) || i.channel === 'POS',
      minor,
    );
    if (refund.gt(gross.minus(ar)))
      throw AppError.unprocessable(
        'REFUND_EXCEEDS_TOTAL',
        'Refund exceeds the remaining credit after receivable reduction.',
      );
    const previous = await this.repo.priorRefunds(tx, orgId, i.id);
    for (const method of ['CASH', 'CARD', 'BANK', 'WALLET'] as const) {
      const paid = sum(
        original.tenders.filter((t) => t.method === method).map((t) => d(t.amount)),
      );
      const prior = sum(previous.filter((t) => t.method === method).map((t) => d(t.amount)));
      const proposed = sum(tenders.filter((t) => t.method === method).map((t) => t.amount));
      if (proposed.gt(paid.minus(prior)))
        throw AppError.unprocessable(
          'REFUND_EXCEEDS_TENDER',
          `Refund exceeds the original remaining ${method.toLowerCase()} payment.`,
        );
    }
    const cash = sum(tenders.filter((t) => t.method === 'CASH').map((t) => t.amount));
    if (shift && cash.gt(0)) {
      const f = await this.repo.shiftFigures(tx, orgId, shift.id);
      const available = d(shift.openingFloat)
        .plus(f.cash)
        .minus(f.cashRefunds)
        .plus(f.payIns)
        .minus(f.payOuts);
      if (cash.gt(available))
        throw AppError.unprocessable(
          'INSUFFICIENT_DRAWER_CASH',
          'Refund exceeds expected cash in this drawer.',
        );
    }
    const credit = gross.minus(ar).minus(refund);
    if (original.isWalkIn && !credit.isZero())
      throw AppError.unprocessable(
        'WALK_IN_NO_CREDIT',
        'Walk-in returns must be fully refunded.',
      );
    if (posQuote && (!gross.eq(posQuote.totals.gross) || !ar.isZero() || !credit.isZero() || !refund.eq(gross)))
      throw AppError.unprocessable('RETURN_REFUND_MISMATCH', 'The POS refund must equal the original invoice return total. Use Sales history for credit returns.');
    // Same deterministic inventory lock order as sale posting. Restore original COGS, not current average.
    for (const p of [...prepared].sort(
      (a, b) =>
        a.source.variantId.localeCompare(b.source.variantId) ||
        a.source.id.localeCompare(b.source.id),
    )) {
      if (p.line.restock && p.source.productType === 'STOCK') {
        const values = splitValue(
          p.cogs,
          p.parts.map((a) => a.quantity),
          minor,
        );
        for (const [index, part] of p.parts.entries())
          await this.engine.receive(tx, orgId, {
            sourceType: 'sales_return',
            sourceId: id,
            sourceLineId: p.id,
            documentNumber,
            businessDate: date,
            userId: auth.userId,
            warehouseId: i.warehouseId,
            variantId: p.source.variantId,
            lotId: part.lotId,
            movementType: 'CUSTOMER_RETURN',
            quantity: part.quantity,
            value: values[index]!,
            allocationIndex: index,
          });
      }
      await this.repo.updateLineReturns(tx, p.source.id, {
        returnedQuantity: p.cumulative.toFixed(6),
        returnedNet: d(p.source.returnedNet).plus(p.net).toFixed(6),
        returnedTax: d(p.source.returnedTax).plus(p.tax).toFixed(6),
        returnedCogs: d(p.source.returnedCogs).plus(p.cogs).toFixed(6),
        lotAllocations: p.allocation,
      });
    }
    const restocked = sum(
      prepared
        .filter((p) => p.line.restock && p.source.productType === 'STOCK')
        .map((p) => p.cogs),
    );
    const discarded = cogs.minus(restocked);
    const journal = await this.posting.postSystem(
      tx,
      orgId,
      {
        businessDate: date,
        description: `${documentNumber}: ${input.reason.trim()}`,
        branchId: i.branchId,
        sourceType: 'sales_return',
        sourceId: id,
        sourceEvent: 'POSTED',
        lines: [
          { mappingKey: 'SALES_RETURNS', amount: net },
          { mappingKey: 'OUTPUT_TAX', amount: tax },
          {
            mappingKey: 'ACCOUNTS_RECEIVABLE',
            partyId: i.customerId,
            amount: ar.plus(credit).negated(),
          },
          ...(['CASH', 'CARD', 'BANK', 'WALLET'] as TenderMethod[]).map((method) => ({
            mappingKey: TENDER_ACCOUNT[method],
            amount: sum(
              tenders.filter((t) => t.method === method).map((t) => t.amount),
            ).negated(),
          })),
          { mappingKey: 'INVENTORY', amount: restocked },
          { mappingKey: 'COST_OF_GOODS_SOLD', amount: restocked.negated() },
        ],
      },
      auth,
    );
    // Non-resaleable returns never enter sellable stock. Reclassify the original COGS as loss.
    if (discarded.gt(0))
      await this.posting.postSystem(
        tx,
        orgId,
        {
          businessDate: date,
          description: `${documentNumber}: non-restock disposition`,
          branchId: i.branchId,
          sourceType: 'sales_return',
          sourceId: id,
          sourceEvent: 'DISPOSITION',
          lines: [
            { mappingKey: 'INVENTORY_ADJUSTMENT', amount: discarded },
            { mappingKey: 'COST_OF_GOODS_SOLD', amount: discarded.negated() },
          ],
        },
        auth,
      );
    // Only POS-created linked returns get a negative invoice receipt in the POS history.
    const neg = (v: string | D) => d(v.toString()).isZero() ? '0' : d(v.toString()).negated().toFixed(6);
    const tenderIds = posQuote ? tenders.map(() => newId()) : [];
    let receipt: SalesInvoice | undefined;
    if (posQuote) {
      const header = await this.repo.receiptHeader(tx, orgId, i.branchId, auth.userId);
      const historical = (i.headerSnapshot ?? {}) as Partial<SalesInvoice['header']>;
      receipt = { id, documentNumber, channel: 'POS', branchId: i.branchId, warehouseId: i.warehouseId,
        registerId: null, shiftId: null, customerId: i.customerId, customerName: original.customerName, isWalkIn: original.isWalkIn,
        businessDate: date, status: 'POSTED', currency: i.currency,
        lines: prepared.map((p, index) => ({ id: p.id, lineNo: index + 1, variantId: p.source.variantId, sku: p.source.sku, description: p.source.description,
          unitId: p.source.unitId, unitCode: posQuote.lines[index]!.unitCode, quantity: neg(p.qty), unitPrice: p.source.unitPrice,
          discount: neg(posQuote.lines[index]!.discount), orderDiscountShare: neg(posQuote.lines[index]!.orderDiscountShare),
          net: neg(p.net), tax: neg(p.tax), gross: neg(p.net.plus(p.tax)), cogs: neg(p.cogs), returnedQuantity: '0', lots: [] })),
        tenders: tenders.map((t, index) => ({ id: tenderIds[index]!, method: t.method, amount: neg(t.amount), tendered: null, change: '0', reference: t.reference })),
        totals: { lineAmount: neg(posQuote.totals.lineAmount), discount: neg(posQuote.totals.discount), net: neg(net), tax: neg(tax), gross: neg(gross) },
        paidTotal: neg(refund), creditAmount: '0', changeGiven: '0', cogsTotal: neg(cogs), returnStatus: 'NONE', voided: false,
        salespersonUserId: i.salespersonUserId, salespersonName: original.salespersonName ?? null, exchangeReturnId: null, exchangeReturnNumber: null,
        header: { ...header, customerName: original.customerName, customerLegalName: historical.customerLegalName ?? null,
          customerTaxRegistrationNo: historical.customerTaxRegistrationNo ?? null, customerAddress: historical.customerAddress ?? null },
        notes: `${input.reason.trim()} · Original invoice: ${i.documentNumber}`, journalEntryId: journal.entry.id, postedAt: new Date().toISOString() };
    }
    try {
      await this.repo.insertReturn(
        tx,
        {
          id,
          orgId,
          documentNumber,
          invoiceId: i.id,
          ...(receipt ? { receiptSnapshot: receipt } : {}),
          branchId: i.branchId,
          warehouseId: i.warehouseId,
          customerId: i.customerId,
          shiftId: shift?.id ?? null,
          kind,
          businessDate: date,
          reason: input.reason.trim(),
          netTotal: net.toFixed(6),
          taxTotal: tax.toFixed(6),
          grossTotal: gross.toFixed(6),
          cogsTotal: cogs.toFixed(6),
          arReduction: ar.toFixed(6),
          refundTotal: refund.toFixed(6),
          customerCredit: credit.toFixed(6),
          journalEntryId: journal.entry.id,
          createdBy: auth.userId,
        },
        prepared.map((p) => ({
          id: p.id,
          orgId,
          returnId: id,
          lineNo: p.index + 1,
          invoiceLineId: p.source.id,
          variantId: p.source.variantId,
          quantity: p.qty.toFixed(6),
          baseQuantity: p.base.toFixed(6),
          restock: p.line.restock,
          net: p.net.toFixed(6),
          tax: p.tax.toFixed(6),
          gross: p.net.plus(p.tax).toFixed(6),
          cogs: p.cogs.toFixed(6),
        })),
        tenders.map((t, index) => ({
          ...(posQuote ? { id: tenderIds[index]! } : {}),
          orgId,
          documentType: 'RETURN',
          documentId: id,
          shiftId: shift?.id ?? null,
          method: t.method,
          amount: t.amount.toFixed(6),
          tendered: null,
          changeGiven: '0',
          reference: t.reference,
        })),
      );
    } catch (e) {
      if (isPgError(e, PG.uniqueViolation, 'sales_tenders_reference_uq'))
        throw AppError.conflict('DUPLICATE_TENDER_REFERENCE', 'Refund reference already used.');
      throw e;
    }
    if (ar.gt(0)) await this.openItems.settle(tx, orgId, item.id, ar.toFixed(6));
    if (credit.gt(0))
      await this.openItems.record(tx, orgId, {
        kind: 'AR',
        partyId: i.customerId,
        branchId: i.branchId,
        sourceType: 'sales_return',
        sourceId: id,
        documentNumber,
        journalEntryId: journal.entry.id,
        documentDate: date,
        dueDate: date,
        originalAmount: credit.negated().toFixed(6),
      });
    // Proportional commission reversal using the original rule and amount.
    await this.commissions.reverseForReturn(tx, orgId, auth, {
      returnId: id,
      documentNumber,
      businessDate: date,
      branchId: i.branchId,
      lines: prepared.map((p) => ({
        returnLineId: p.id,
        invoiceLineId: p.source.id,
        soldQuantity: p.source.quantity,
        cumulativeReturned: p.cumulative.toFixed(6),
      })),
    });
    if (shift) await this.repo.bumpShift(tx, orgId, shift.id);
    await this.audit.record(tx, {
      orgId,
      branchId: i.branchId,
      actorUserId: auth.userId,
      action: kind === 'VOID' ? 'sales_invoice.voided' : 'sales_return.posted',
      entityType: 'sales_return',
      entityId: id,
      correlationId: auth.requestId ?? null,
      reason: input.reason.trim(),
      after: {
        invoiceId: i.id,
        gross: gross.toFixed(minor),
        refund: refund.toFixed(minor),
        arReduction: ar.toFixed(minor),
        customerCredit: credit.toFixed(minor),
      },
    });
    return { id };
  }
}
