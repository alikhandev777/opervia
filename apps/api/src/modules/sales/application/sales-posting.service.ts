import { Injectable } from '@nestjs/common';
import { newId, type TransactionContext } from '@erp/db';
import type { SalesInvoice } from '@erp/contracts';
import { ExactDecimal } from '@erp/domain';
import { isPgError, PG } from '../../../core/db/pg-errors.ts';
import { AppError } from '../../../core/errors/app-error.ts';
import { AuditService } from '../../../core/platform/audit.service.ts';
import { NumberingService } from '../../../core/platform/numbering.service.ts';
import type { OrgAuthContext } from '../../../core/security/auth-context.ts';
import { TenantSettingsService } from '../../../core/tenancy/tenant-settings.service.ts';
import {
  OpenItemsService,
  PostingService,
  type SystemJournalLine,
} from '../../accounting/public.ts';
import { InventoryEngine } from '../../inventory/public.ts';
import { PartiesService } from '../../parties/public.ts';
import { CommissionsService } from '../../commissions/public.ts';
import { SalesRepository } from '../infrastructure/sales.repository.ts';
import { SalePricingService, quoteVersion, type SaleLineRequest } from './sale-pricing.service.ts';

type D = InstanceType<typeof ExactDecimal>;
const dec = (v: string | number) => new ExactDecimal(v);
export type TenderMethod = 'CASH' | 'CARD' | 'BANK' | 'WALLET';
export interface TenderRequest {
  method: TenderMethod;
  amount: string;
  tendered?: string | null;
  reference?: string | null;
}
export const TENDER_ACCOUNT: Record<TenderMethod, string> = {
  CASH: 'CASH_ON_HAND',
  CARD: 'CARD_CLEARING',
  BANK: 'BANK_DEFAULT',
  WALLET: 'WALLET_CLEARING',
};

export interface SaleCommand {
  invoiceId: string;
  expectedQuoteVersion?: string;
  channel: 'POS' | 'BACK_OFFICE';
  businessDate: string;
  branchId: string;
  warehouseId: string;
  registerId: string | null;
  shiftId: string | null;
  customerId?: string | null;
  salespersonUserId?: string | null;
  exchangeReturnId?: string | null;
  orderDiscount?: string | null;
  notes?: string | null;
  overrideReason?: string | null;
  lines: SaleLineRequest[];
  tenders: TenderRequest[];
}

/** Validates tenders: positive exact amounts, change only from cash, references for non-cash. */
export function validateTenders(tenders: TenderRequest[], allowCash: boolean, minorUnits: number) {
  let applied = dec(0);
  let change = dec(0);
  const normalized = tenders.map((t, i) => {
    const n = i + 1;
    const amount = dec(t.amount);
    if (amount.lte(0) || amount.decimalPlaces() > minorUnits) {
      throw AppError.unprocessable(
        'INVALID_TENDER',
        `Tender ${n}: the amount must be positive with at most ${minorUnits} decimals.`,
      );
    }
    if (t.method === 'CASH' && !allowCash)
      throw AppError.unprocessable(
        'CASH_REQUIRES_SHIFT',
        'Cash is taken only on an open register shift.',
      );
    let tendered: D | null = null;
    let lineChange = dec(0);
    if (t.method === 'CASH') {
      tendered = t.tendered ? dec(t.tendered) : amount;
      if (
        tendered.decimalPlaces() > minorUnits ||
        tendered.gte('100000000000000') ||
        tendered.lt(amount)
      )
        throw AppError.unprocessable(
          'INVALID_TENDER',
          `Tender ${n}: cash received is less than the amount applied.`,
        );
      lineChange = tendered.minus(amount);
    } else {
      if (t.tendered && !dec(t.tendered).eq(amount)) {
        throw AppError.unprocessable(
          'CHANGE_FROM_NON_CASH',
          `Tender ${n}: change can only come from cash.`,
        );
      }
      if (!t.reference?.trim())
        throw AppError.unprocessable(
          'REFERENCE_REQUIRED',
          `Tender ${n}: enter the ${t.method.toLowerCase()} transaction reference.`,
        );
    }
    applied = applied.plus(amount);
    change = change.plus(lineChange);
    return {
      method: t.method,
      amount,
      tendered,
      change: lineChange,
      reference: t.reference?.trim() || null,
    };
  });
  return { tenders: normalized, applied, change };
}

const addDays = (date: string, days: number) => {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

/**
 * Posts a sale atomically (spec §7 posting pattern, §12.2): sales invoice + snapshots, FEFO stock
 * issue at weighted average (expired lots never sold), Dr AR / Cr revenue + output tax, Dr COGS /
 * Cr inventory, tender settlement Dr cash/clearing / Cr AR, the AR open item and audit, all in the
 * caller's transaction.
 */
@Injectable()
export class SalesPostingService {
  constructor(
    private readonly repository: SalesRepository,
    private readonly pricing: SalePricingService,
    private readonly engine: InventoryEngine,
    private readonly parties: PartiesService,
    private readonly posting: PostingService,
    private readonly openItems: OpenItemsService,
    private readonly numbering: NumberingService,
    private readonly tenant: TenantSettingsService,
    private readonly audit: AuditService,
    private readonly commissions: CommissionsService,
  ) {}

  /** Warehouse POS return without an original receipt. A real credit note, never a fake sale. */
  async postUnlinkedReturn(tx: TransactionContext, auth: OrgAuthContext, cmd: SaleCommand): Promise<string> {
    if (!auth.permissions.has('sales.return'))
      throw new AppError(403, 'PERMISSION_DENIED', 'Forbidden', 'Missing permission: sales.return');
    if (cmd.channel !== 'POS' || cmd.shiftId || cmd.registerId || cmd.exchangeReturnId)
      throw AppError.unprocessable('INVALID_RETURN_LOCATION', 'Use the warehouse POS for an unlinked return.');
    const orgId = auth.organizationId;
    const settings = await this.tenant.get(tx, orgId, true);
    const minor = settings.currencyMinorUnits;
    const rounding = settings.roundingMode === 'HALF_EVEN' ? ExactDecimal.ROUND_HALF_EVEN : ExactDecimal.ROUND_HALF_UP;
    const customer = await this.parties.customerForSale(tx, orgId, cmd.customerId, true);
    await this.posting.assertPostingDate(tx, orgId, cmd.businessDate, auth);
    const salespersonUserId = cmd.salespersonUserId ?? auth.userId;
    const [salesperson] = await this.repository.salespeople(tx, orgId, salespersonUserId);
    if (salespersonUserId !== auth.userId && !salesperson)
      throw AppError.unprocessable('INVALID_SALESPERSON', 'Select an active organization member.');
    const priced = await this.pricing.price(tx, orgId, {
      businessDate: cmd.businessDate, priceListId: customer.priceListId, orderDiscount: cmd.orderDiscount ?? null,
      lines: cmd.lines, permissions: auth.permissions, minorUnits: minor, roundingMode: settings.roundingMode,
    });
    if (cmd.expectedQuoteVersion !== quoteVersion({ orgId, warehouseId: cmd.warehouseId, customerId: customer.id, date: cmd.businessDate, returnMode: true }, priced))
      throw AppError.conflict('QUOTE_CHANGED', 'Prices or taxes changed. Review a new quote before refunding.');
    if (priced.lines.some((l) => l.productType === 'STOCK' && l.trackLots))
      throw AppError.unprocessable('LOT_REQUIRED', 'Lot-tracked items require an invoice-linked return from sales history.');
    if ((dec(priced.totals.discount).gt(0) || priced.lines.some((l) => !l.unitPrice.eq(l.listPrice))) && !cmd.overrideReason?.trim())
      throw AppError.unprocessable('OVERRIDE_REASON_REQUIRED', 'Record the reason for the discount or price override.');
    const gross = dec(priced.totals.gross);
    const { tenders, applied, change } = validateTenders(cmd.tenders, true, minor);
    if (gross.lte(0) || !applied.eq(gross) || !change.isZero())
      throw AppError.unprocessable('INVALID_RETURN_REFUND', 'Unlinked returns must refund the exact positive total, without credit or change.');
    const id = cmd.invoiceId;
    const documentNumber = await this.numbering.next(tx, { orgId, documentType: 'SALES_RETURN', prefix: 'SR', periodKey: cmd.businessDate.slice(0, 4) });
    const reason = cmd.notes?.trim().slice(0, 300) || 'POS return without original invoice';
    const header = await this.repository.receiptHeader(tx, orgId, cmd.branchId, auth.userId);
    const lineIds = priced.lines.map(() => newId());
    const costs = new Map<number, D>();
    const order = priced.lines.map((_, i) => i).sort((a,b) => priced.lines[a]!.variantId.localeCompare(priced.lines[b]!.variantId) || a-b);
    // Obtain one cost per variant before receiving the first line of that variant.
    const unitCosts = new Map<string, D>();
    for (const i of order) {
      const l = priced.lines[i]!;
      if (l.productType !== 'STOCK') { costs.set(i, dec(0)); continue; }
      let unitCost = unitCosts.get(l.variantId);
      if (unitCost === undefined) {
        unitCost = await this.engine.unlinkedReturnCost(tx, orgId, cmd.warehouseId, l.variantId);
        unitCosts.set(l.variantId, unitCost);
      }
      const value = unitCost.times(l.baseQuantity).toDecimalPlaces(minor, rounding);
      await this.engine.receive(tx, orgId, { sourceType: 'sales_return', sourceId: id, sourceLineId: lineIds[i]!, documentNumber,
        businessDate: cmd.businessDate, userId: auth.userId, warehouseId: cmd.warehouseId, variantId: l.variantId,
        lotId: null, movementType: 'CUSTOMER_RETURN', quantity: l.baseQuantity, value });
      costs.set(i, value);
    }
    const cogs = [...costs.values()].reduce((s, c) => s.plus(c), dec(0));
    const journal = await this.posting.postSystem(tx, orgId, {
      businessDate: cmd.businessDate, description: `${documentNumber}: ${reason}`, branchId: cmd.branchId,
      sourceType: 'sales_return', sourceId: id, sourceEvent: 'POSTED',
      lines: [
        { mappingKey: 'SALES_RETURNS', amount: dec(priced.totals.net) },
        { mappingKey: 'OUTPUT_TAX', amount: dec(priced.totals.tax) },
        { mappingKey: 'INVENTORY', amount: cogs },
        { mappingKey: 'COST_OF_GOODS_SOLD', amount: cogs.negated() },
        ...(['CASH', 'CARD', 'BANK', 'WALLET'] as const).map((m) => ({ mappingKey: TENDER_ACCOUNT[m], amount: tenders.filter((t) => t.method === m).reduce((s,t) => s.plus(t.amount),dec(0)).negated(), description: `${m.toLowerCase()} refund` })),
      ],
    }, auth);
    const neg = (v: string | D) => dec(v.toString()).isZero() ? '0' : dec(v.toString()).negated().toFixed(6);
    const receiptLines: SalesInvoice['lines'] = priced.lines.map((l,i) => ({
      id: lineIds[i]!, lineNo: i+1, variantId: l.variantId, sku: l.sku, description: l.description,
      unitId: l.unitId, unitCode: l.unitCode, quantity: neg(l.quantity), unitPrice: l.unitPrice.toFixed(6),
      discount: neg(l.discount), orderDiscountShare: neg(l.orderDiscountShare), net: neg(l.net), tax: neg(l.tax), gross: neg(l.gross),
      cogs: neg(costs.get(i)!), returnedQuantity: '0', lots: [],
    }));
    const tenderIds = tenders.map(() => newId());
    const receipt: SalesInvoice = {
      id, documentNumber, channel: 'POS', branchId: cmd.branchId, warehouseId: cmd.warehouseId, registerId: null, shiftId: null,
      customerId: customer.id, customerName: customer.name, isWalkIn: customer.isWalkIn, businessDate: cmd.businessDate,
      status: 'POSTED', currency: priced.currency, lines: receiptLines,
      tenders: tenders.map((t,i) => ({ id: tenderIds[i]!, method: t.method, amount: neg(t.amount), tendered: null, change: '0', reference: t.reference })),
      totals: { lineAmount: neg(priced.totals.lineAmount), discount: neg(priced.totals.discount), net: neg(priced.totals.net), tax: neg(priced.totals.tax), gross: neg(gross) },
      paidTotal: neg(applied), creditAmount: '0', changeGiven: '0', cogsTotal: neg(cogs), returnStatus: 'NONE', voided: false,
      salespersonUserId, salespersonName: salesperson?.displayName ?? header.cashierName, exchangeReturnId: null, exchangeReturnNumber: null,
      header: { ...header, customerName: customer.name, customerLegalName: customer.legalName ?? null, customerTaxRegistrationNo: customer.taxRegistrationNo ?? null, customerAddress: customer.address ?? null },
      notes: cmd.notes?.trim() || null, journalEntryId: journal.entry.id, postedAt: new Date().toISOString(),
    };
    try {
      await this.repository.insertReturn(tx, {
        id, orgId, documentNumber, invoiceId: null, receiptSnapshot: receipt, branchId: cmd.branchId, warehouseId: cmd.warehouseId,
        customerId: customer.id, shiftId: null, kind: 'RETURN', businessDate: cmd.businessDate, reason,
        netTotal: priced.totals.net, taxTotal: priced.totals.tax, grossTotal: priced.totals.gross, cogsTotal: cogs.toFixed(6),
        arReduction: '0', refundTotal: applied.toFixed(6), customerCredit: '0', journalEntryId: journal.entry.id, createdBy: auth.userId,
      }, priced.lines.map((l,i) => ({
        id: lineIds[i]!, orgId, returnId: id, lineNo: i+1, invoiceLineId: null,
        receiptLine: { ...receiptLines[i]!, unitFactor: l.unitFactor, taxSnapshot: l.taxSnapshot }, variantId: l.variantId,
        quantity: l.quantity.toFixed(6), baseQuantity: l.baseQuantity.toFixed(6), restock: true,
        net: l.net, tax: l.tax, gross: l.gross, cogs: costs.get(i)!.toFixed(6),
      })), tenders.map((t,i) => ({ id: tenderIds[i]!, orgId, documentType: 'RETURN', documentId: id, shiftId: null,
        method: t.method, amount: t.amount.toFixed(6), tendered: null, changeGiven: '0', reference: t.reference })));
    } catch (error) {
      if (isPgError(error, PG.uniqueViolation, 'sales_tenders_reference_uq'))
        throw AppError.conflict('DUPLICATE_TENDER_REFERENCE', 'Refund reference already used.');
      throw error;
    }
    await this.audit.record(tx, { orgId, branchId: cmd.branchId, actorUserId: auth.userId, action: 'sales_return.posted',
      reason, entityType: 'sales_return', entityId: id, correlationId: auth.requestId ?? null,
      after: { documentNumber, invoiceId: null, gross: gross.toFixed(minor), refund: applied.toFixed(minor), costPolicy: 'WAREHOUSE_AVERAGE_OR_LAST_MOVEMENT_OR_ZERO',
        zeroCostVariantIds: [...unitCosts].filter(([, cost]) => cost.isZero()).map(([variantId]) => variantId), salespersonUserId } });
    return id;
  }

  async post(tx: TransactionContext, auth: OrgAuthContext, cmd: SaleCommand): Promise<string> {
    const orgId = auth.organizationId;
    const settings = await this.tenant.get(tx, orgId, true);
    const minor = settings.currencyMinorUnits;
    const customer = await this.parties.customerForSale(tx, orgId, cmd.customerId, true);
    await this.posting.assertPostingDate(tx, orgId, cmd.businessDate, auth);
    const salespersonUserId = cmd.salespersonUserId ?? auth.userId;
    if (
      salespersonUserId !== auth.userId &&
      !(await this.repository.salespeople(tx, orgId, salespersonUserId)).length
    )
      throw AppError.unprocessable(
        'INVALID_SALESPERSON',
        'The salesperson is not an active member of this organization.',
      );
    if (cmd.exchangeReturnId) {
      const ex = await this.repository.exchangeCandidate(tx, orgId, cmd.exchangeReturnId);
      if (!ex || ex.ret.branchId !== cmd.branchId) throw AppError.notFound('Sales return');
      if (ex.ret.kind !== 'RETURN' || ex.ret.customerId !== customer.id)
        throw AppError.unprocessable(
          'INVALID_EXCHANGE',
          'An exchange links a return of the same customer (voids cannot be exchanged).',
        );
      if (ex.linked)
        throw AppError.conflict(
          'EXCHANGE_ALREADY_LINKED',
          'This return already has an exchange sale.',
        );
      if (cmd.businessDate < ex.ret.businessDate)
        throw AppError.unprocessable(
          'INVALID_EXCHANGE',
          'Exchange sale cannot predate the return.',
        );
    }
    const header = await this.repository.receiptHeader(tx, orgId, cmd.branchId, auth.userId);
    const priced = await this.pricing.price(tx, orgId, {
      businessDate: cmd.businessDate,
      applyCatalogDiscounts: cmd.channel === 'POS',
      priceListId: customer.priceListId,
      orderDiscount: cmd.orderDiscount ?? null,
      lines: cmd.lines,
      permissions: auth.permissions,
      minorUnits: minor,
      roundingMode: settings.roundingMode,
    });
    if (
      cmd.channel === 'POS' &&
      cmd.expectedQuoteVersion !==
        quoteVersion(
          {
            orgId,
            ...(cmd.shiftId ? { shiftId: cmd.shiftId } : { warehouseId: cmd.warehouseId }),
            customerId: customer.id,
            date: cmd.businessDate,
          },
          priced,
        )
    ) {
      throw AppError.conflict(
        'QUOTE_CHANGED',
        'Prices or taxes changed. Request and review a new quote before payment.',
      );
    }
    if (
      (dec(cmd.orderDiscount ?? '0').gt(0) ||
        priced.lines.some((l) => (!l.catalogDiscount && l.discount.gt(0)) || !l.unitPrice.eq(l.listPrice))) &&
      !cmd.overrideReason?.trim()
    ) {
      throw AppError.unprocessable(
        'OVERRIDE_REASON_REQUIRED',
        'Record the reason for the discount or price override.',
      );
    }
    const gross = dec(priced.totals.gross);
    const { tenders, applied, change } = validateTenders(cmd.tenders, cmd.channel === 'POS', minor);
    if (applied.gt(gross))
      throw AppError.unprocessable(
        'TENDER_EXCEEDS_TOTAL',
        `Tenders ${applied.toFixed(minor)} exceed the total ${gross.toFixed(minor)}.`,
      );
    const credit = gross.minus(applied);
    if (credit.gt(0)) {
      if (!auth.permissions.has('sales.credit'))
        throw new AppError(
          403,
          'PERMISSION_DENIED',
          'Forbidden',
          'Missing permission: sales.credit',
        );
      if (customer.isWalkIn)
        throw AppError.unprocessable(
          'WALK_IN_NO_CREDIT',
          'A walk-in customer must pay in full; select a credit customer.',
        );
      if (await this.openItems.hasOverdueReceivable(tx, orgId, customer.id, cmd.businessDate)) {
        throw AppError.unprocessable(
          'OVERDUE_RECEIVABLE',
          'Clear overdue customer invoices before extending new credit.',
        );
      }
      const outstanding = await this.openItems.outstanding(tx, orgId, 'AR', customer.id);
      if (outstanding.plus(credit).gt(customer.creditLimit)) {
        throw AppError.unprocessable(
          'CREDIT_LIMIT_EXCEEDED',
          `${customer.name} would owe ${outstanding.plus(credit).toFixed(minor)}, above the credit limit ${dec(customer.creditLimit).toFixed(minor)}.`,
        );
      }
    }

    const invoiceId = cmd.invoiceId;
    const documentNumber = await this.numbering.next(tx, {
      orgId,
      documentType: 'SALES_INVOICE',
      prefix: cmd.channel === 'POS' ? 'POS' : 'INV',
      periodKey: cmd.businessDate.slice(0, 4),
    });
    const lineIds = priced.lines.map(() => newId());
    const cogsByLine = new Map<
      number,
      {
        cogs: D;
        allocations: { lotId: string | null; quantity: string; value: string; returned: string }[];
      }
    >();
    const order = priced.lines
      .map((l, i) => i)
      .sort(
        (a, b) => priced.lines[a]!.variantId.localeCompare(priced.lines[b]!.variantId) || a - b,
      );
    for (const i of order) {
      const line = priced.lines[i]!;
      if (line.productType !== 'STOCK') {
        cogsByLine.set(i, { cogs: dec(0), allocations: [] });
        continue;
      }
      const issued = await this.engine.issue(tx, orgId, {
        sourceType: 'sales_invoice',
        sourceId: invoiceId,
        sourceLineId: lineIds[i]!,
        documentNumber,
        businessDate: cmd.businessDate,
        userId: auth.userId,
        warehouseId: cmd.warehouseId,
        variantId: line.variantId,
        movementType: 'SALE_ISSUE',
        quantity: line.baseQuantity,
        lot: line.trackLots ? 'FEFO' : null,
        sellableOn: cmd.businessDate,
        minorUnits: minor,
        rounding: settings.roundingMode,
      });
      cogsByLine.set(i, {
        cogs: issued.value,
        allocations: issued.allocations.map((a) => ({
          lotId: a.lotId,
          quantity: a.quantity.toFixed(6),
          value: a.value.toFixed(6),
          returned: '0',
        })),
      });
    }
    const cogsTotal = [...cogsByLine.values()].reduce((s, c) => s.plus(c.cogs), dec(0));
    const byMethod = (m: TenderMethod) =>
      tenders.filter((t) => t.method === m).reduce((s, t) => s.plus(t.amount), dec(0));
    if (gross.isZero() && cogsTotal.isZero())
      throw AppError.unprocessable('EMPTY_SALE', 'The sale has no value.');

    const lines: SystemJournalLine[] = [
      {
        mappingKey: 'ACCOUNTS_RECEIVABLE',
        amount: gross,
        partyId: customer.id,
        description: 'Sale',
      },
      { mappingKey: 'SALES_REVENUE', amount: dec(priced.totals.net).negated() },
      { mappingKey: 'OUTPUT_TAX', amount: dec(priced.totals.tax).negated() },
      { mappingKey: 'COST_OF_GOODS_SOLD', amount: cogsTotal },
      { mappingKey: 'INVENTORY', amount: cogsTotal.negated() },
      ...(['CASH', 'CARD', 'BANK', 'WALLET'] as const).map((m) => ({
        mappingKey: TENDER_ACCOUNT[m],
        amount: byMethod(m),
        description: `${m.toLowerCase()} received`,
      })),
      {
        mappingKey: 'ACCOUNTS_RECEIVABLE',
        amount: applied.negated(),
        partyId: customer.id,
        description: 'Settled at sale',
      },
    ];
    const journal = await this.posting.postSystem(
      tx,
      orgId,
      {
        businessDate: cmd.businessDate,
        description: `${documentNumber} ${customer.name}`,
        branchId: cmd.branchId,
        sourceType: 'sales_invoice',
        sourceId: invoiceId,
        sourceEvent: 'POSTED',
        lines,
      },
      auth,
    );
    try {
      await this.repository.insertInvoice(
        tx,
        {
          id: invoiceId,
          orgId,
          documentNumber,
          channel: cmd.channel,
          branchId: cmd.branchId,
          warehouseId: cmd.warehouseId,
          registerId: cmd.registerId,
          shiftId: cmd.shiftId,
          customerId: customer.id,
          salespersonUserId,
          exchangeReturnId: cmd.exchangeReturnId ?? null,
          headerSnapshot: {
            ...header,
            customerName: customer.name,
            customerLegalName: customer.legalName ?? null,
            customerTaxRegistrationNo: customer.taxRegistrationNo ?? null,
            customerAddress: customer.address ?? null,
          },
          businessDate: cmd.businessDate,
          currency: priced.currency,
          lineAmountTotal: priced.totals.lineAmount,
          discountTotal: priced.totals.discount,
          netTotal: priced.totals.net,
          taxTotal: priced.totals.tax,
          grossTotal: priced.totals.gross,
          cogsTotal: cogsTotal.toFixed(6),
          paidTotal: applied.toFixed(6),
          creditAmount: credit.toFixed(6),
          changeGiven: change.toFixed(6),
          orderDiscount: cmd.orderDiscount ?? '0',
          notes: cmd.notes?.trim() || null,
          journalEntryId: journal.entry.id,
          createdBy: auth.userId,
        },
        priced.lines.map((l, i) => ({
          id: lineIds[i]!,
          orgId,
          invoiceId,
          lineNo: i + 1,
          variantId: l.variantId,
          sku: l.sku,
          description: l.description,
          productType: l.productType,
          unitId: l.unitId,
          unitFactor: l.unitFactor,
          quantity: l.quantity.toFixed(6),
          baseQuantity: l.baseQuantity.toFixed(6),
          unitPrice: l.unitPrice.toFixed(6),
          listPrice: l.listPrice.toFixed(6),
          discount: l.discount.toFixed(6),
          catalogDiscountId: l.catalogDiscount?.id ?? null,
          catalogDiscountName: l.catalogDiscount?.name ?? null,
          orderDiscountShare: l.orderDiscountShare,
          net: l.net,
          tax: l.tax,
          gross: l.gross,
          cogs: cogsByLine.get(i)!.cogs.toFixed(6),
          taxSnapshot: l.taxSnapshot as object,
          lotAllocations: cogsByLine.get(i)!.allocations,
        })),
        tenders.map((t) => ({
          orgId,
          documentType: 'SALE',
          documentId: invoiceId,
          shiftId: cmd.shiftId,
          method: t.method,
          amount: t.amount.toFixed(6),
          tendered: t.tendered ? t.tendered.toFixed(6) : null,
          changeGiven: t.change.toFixed(6),
          reference: t.reference,
        })),
      );
    } catch (error) {
      if (isPgError(error, PG.uniqueViolation, 'sales_invoices_exchange_uq'))
        throw AppError.conflict(
          'EXCHANGE_ALREADY_LINKED',
          'This return already has an exchange sale.',
        );
      if (isPgError(error, PG.uniqueViolation, 'sales_tenders_reference_uq')) {
        throw AppError.conflict(
          'DUPLICATE_TENDER_REFERENCE',
          'This card, wallet or bank reference was already used.',
        );
      }
      throw error;
    }
    if (gross.gt(0)) {
      await this.openItems.record(tx, orgId, {
        kind: 'AR',
        partyId: customer.id,
        branchId: cmd.branchId,
        sourceType: 'sales_invoice',
        sourceId: invoiceId,
        documentNumber,
        journalEntryId: journal.entry.id,
        documentDate: cmd.businessDate,
        dueDate: credit.gt(0) ? addDays(cmd.businessDate, customer.netDays ?? 0) : cmd.businessDate,
        originalAmount: gross.toFixed(6),
        settledAmount: applied.toFixed(6),
      });
    }
    await this.audit.record(tx, {
      orgId,
      branchId: cmd.branchId,
      actorUserId: auth.userId,
      action: 'sales_invoice.posted',
      reason: cmd.overrideReason?.trim() || null,
      entityType: 'sales_invoice',
      entityId: invoiceId,
      correlationId: auth.requestId ?? null,
      after: {
        documentNumber,
        channel: cmd.channel,
        gross: gross.toFixed(minor),
        paid: applied.toFixed(minor),
        credit: credit.toFixed(minor),
        shiftId: cmd.shiftId,
        salespersonUserId,
        exchangeReturnId: cmd.exchangeReturnId ?? null,
      },
    });
    // Commission is earned atomically with the sale (spec §10.1/§10.3).
    await this.commissions.accrueSale(tx, orgId, auth, {
      invoiceId,
      documentNumber,
      businessDate: cmd.businessDate,
      branchId: cmd.branchId,
      salespersonUserId,
      lines: priced.lines.map((l, i) => ({
        lineId: lineIds[i]!,
        variantId: l.variantId,
        net: l.net,
        cogs: cogsByLine.get(i)!.cogs.toFixed(6),
        baseQuantity: l.baseQuantity.toFixed(6),
      })),
    });
    return invoiceId;
  }
}
