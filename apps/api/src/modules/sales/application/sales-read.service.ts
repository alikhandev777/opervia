import { Injectable } from '@nestjs/common';
import type {
  SalesInvoice,
  SalesInvoiceList,
  ListSalesInvoicesParams,
  SalesReturn,
  SalesReturnList,
  ListSalesReturnsParams,
  ReceiptHeader,
  SalespersonList,
} from '@erp/contracts';
import type { TransactionContext } from '@erp/db';
import { ExactDecimal } from '@erp/domain';
import { UnitOfWork } from '../../../core/db/unit-of-work.ts';
import { AppError } from '../../../core/errors/app-error.ts';
import type { PageRequest } from '../../../core/http/pagination.ts';
import type { OrgAuthContext } from '../../../core/security/auth-context.ts';
import { SalesRepository } from '../infrastructure/sales.repository.ts';

interface LotAllocation {
  lotId: string | null;
  quantity: string;
  value: string;
  returned: string;
}

/** Posted snapshot; documents posted before snapshots existed fall back to the current name. */
function receiptHeader(snapshot: unknown, customerName: string): ReceiptHeader {
  const h = (snapshot ?? {}) as Partial<ReceiptHeader>;
  return {
    organizationName: h.organizationName ?? '',
    branchCode: h.branchCode ?? '',
    branchName: h.branchName ?? '',
    customerName: h.customerName ?? customerName,
    customerLegalName: h.customerLegalName ?? null,
    customerTaxRegistrationNo: h.customerTaxRegistrationNo ?? null,
    customerAddress: h.customerAddress ?? null,
    cashierName: h.cashierName ?? '',
  };
}

@Injectable()
export class SalesReadService {
  constructor(
    private readonly repo: SalesRepository,
    private readonly uow: UnitOfWork,
  ) {}

  exists(tx: TransactionContext, orgId: string, id: string) {
    return this.repo.invoiceExists(tx, orgId, id);
  }

  returnExists(tx: TransactionContext, orgId: string, id: string) {
    return this.repo.returnExists(tx, orgId, id);
  }

  async salespeople(auth: OrgAuthContext): Promise<SalespersonList> {
    return { items: await this.repo.salespeople(this.uow.db, auth.organizationId) };
  }

  async list(
    auth: OrgAuthContext,
    filters: ListSalesInvoicesParams,
    page: PageRequest,
  ): Promise<SalesInvoiceList> {
    const { rows, total } = await this.repo.listInvoices(
      this.uow.db,
      auth.organizationId,
      { ...filters, branchId: auth.branchId },
      page,
    );
    const status = await this.repo.returnStatus(
      this.uow.db,
      auth.organizationId,
      rows.map((r) => r.id),
    );
    return {
      ...page,
      total,
      items: rows.map((row) => ({ ...row, returnStatus: status.get(row.id) ?? 'NONE' })),
    };
  }

  async listReturns(
    auth: OrgAuthContext,
    filters: ListSalesReturnsParams,
    page: PageRequest,
  ): Promise<SalesReturnList> {
    const { rows, total } = await this.repo.listReturns(
      this.uow.db,
      auth.organizationId,
      { ...filters, branchId: auth.branchId },
      page,
    );
    return {
      ...page,
      total,
      items: rows.map(({ ret: r, customerName, invoiceNumber }) => ({
        id: r.id,
        documentNumber: r.documentNumber,
        invoiceId: r.invoiceId,
        invoiceNumber,
        customerName,
        businessDate: r.businessDate,
        grossTotal: r.grossTotal,
        refundTotal: r.refundTotal,
        kind: r.kind as SalesReturn['kind'],
      })),
    };
  }

  async salesReturn(auth: OrgAuthContext, id: string, own = false): Promise<SalesReturn> {
    return this.uow.run(
      async (tx) => {
        const row = await this.repo.getReturn(tx, auth.organizationId, id, auth.branchId);
        if (!row || (own && row.ret.createdBy !== auth.userId))
          throw AppError.notFound('Sales return');
        const r = row.ret;
        const cost = auth.permissions.has('inventory.cost.read');
        return {
          id: r.id,
          documentNumber: r.documentNumber,
          invoiceId: r.invoiceId,
          invoiceNumber: row.invoiceNumber,
          customerId: r.customerId,
          customerName: row.customerName,
          shiftId: r.shiftId,
          kind: r.kind as SalesReturn['kind'],
          exchangeInvoiceId: row.exchange?.id ?? null,
          exchangeInvoiceNumber: row.exchange?.documentNumber ?? null,
          businessDate: r.businessDate,
          reason: r.reason,
          lines: row.lines.map(({ line: l, sku, description }) => ({
            id: l.id,
            lineNo: l.lineNo,
            invoiceLineId: l.invoiceLineId,
            variantId: l.variantId,
            sku,
            description,
            quantity: l.quantity,
            restock: l.restock,
            net: l.net,
            tax: l.tax,
            gross: l.gross,
            cogs: cost ? l.cogs : null,
          })),
          totals: { net: r.netTotal, tax: r.taxTotal, gross: r.grossTotal },
          arReduction: r.arReduction,
          refundTotal: r.refundTotal,
          customerCredit: r.customerCredit,
          refunds: row.tenders.map((t) => ({
            id: t.id,
            method: t.method as SalesReturn['refunds'][number]['method'],
            amount: t.amount,
            tendered: t.tendered,
            change: t.changeGiven,
            reference: t.reference,
          })),
          journalEntryId: r.journalEntryId,
          createdAt: r.createdAt.toISOString(),
        };
      },
      { isolationLevel: 'repeatable read' },
    );
  }

  async invoice(
    auth: OrgAuthContext,
    id: string,
    ownShiftId?: string | null,
  ): Promise<SalesInvoice> {
    return this.uow.run(
      async (tx) => {
        const row = await this.repo.getInvoice(tx, auth.organizationId, id, auth.branchId);
        if (!row) {
          const ret = await this.repo.getReturn(tx, auth.organizationId, id, auth.branchId);
          if (!ret || !ret.ret.receiptSnapshot ||
              (ownShiftId !== undefined && (ret.ret.shiftId !== ownShiftId || ret.ret.createdBy !== auth.userId)))
            throw AppError.notFound('Sales invoice');
          const receipt = ret.ret.receiptSnapshot as SalesInvoice;
          const cost = auth.permissions.has('inventory.cost.read');
          const cancelled = Boolean(ret.exchange?.documentNumber.startsWith('RC-'));
          // Derive eligibility from the persisted return, not from a secondary browser request.
          // The cancellation command still checks permissions, available stock and posting date under lock.
          const r = ret.ret;
          const posReturnCancellationEligible = !ret.exchange && r.kind === 'RETURN' &&
            r.invoiceId === null && r.shiftId === null && receipt.channel === 'POS' &&
            new ExactDecimal(r.arReduction).isZero() && new ExactDecimal(r.customerCredit).isZero() &&
            new ExactDecimal(r.refundTotal).eq(r.grossTotal) && ret.tenders.length > 0 &&
            ret.tenders.every((t) => t.method === 'CASH') && ret.lines.length > 0 &&
            ret.lines.every(({ line }) => line.restock);
          return { ...receipt, voided: cancelled, returnStatus: cancelled ? 'FULL' : receipt.returnStatus,
            posReturnCancellationEligible, cogsTotal: cost ? receipt.cogsTotal : null,
            lines: receipt.lines.map((l) => ({ ...l, cogs: cost ? l.cogs : null })) };
        }
        if (
          !row ||
          (ownShiftId !== undefined &&
            (row.invoice.shiftId !== ownShiftId || row.invoice.createdBy !== auth.userId))
        )
          throw AppError.notFound('Sales invoice');
        const i = row.invoice;
        const cost = auth.permissions.has('inventory.cost.read');
        const lotIds = row.lines.flatMap(({ line }) =>
          (line.lotAllocations as LotAllocation[]).flatMap((a) => (a.lotId ? [a.lotId] : [])),
        );
        const lots = new Map(
          (await this.repo.lots(tx, auth.organizationId, [...new Set(lotIds)])).map((l) => [
            l.id,
            l,
          ]),
        );
        const anyReturned = row.lines.some(({ line }) =>
          new ExactDecimal(line.returnedQuantity).gt(0),
        );
        const allReturned = row.lines.every(({ line }) =>
          new ExactDecimal(line.returnedQuantity).eq(line.quantity),
        );
        return {
          id: i.id,
          documentNumber: i.documentNumber,
          channel: i.channel as SalesInvoice['channel'],
          branchId: i.branchId,
          warehouseId: i.warehouseId,
          registerId: i.registerId,
          shiftId: i.shiftId,
          customerId: i.customerId,
          customerName: row.customerName,
          isWalkIn: row.isWalkIn,
          businessDate: i.businessDate,
          status: 'POSTED',
          currency: i.currency,
          lines: row.lines.map(({ line: l, unitCode }) => ({
            id: l.id,
            lineNo: l.lineNo,
            variantId: l.variantId,
            sku: l.sku,
            description: l.description,
            unitId: l.unitId,
            unitCode,
            quantity: l.quantity,
            unitPrice: l.unitPrice,
            discount: l.discount,
            ...(l.catalogDiscountName ? { catalogDiscountName: l.catalogDiscountName } : {}),
            orderDiscountShare: l.orderDiscountShare,
            net: l.net,
            tax: l.tax,
            gross: l.gross,
            cogs: cost ? l.cogs : null,
            returnedQuantity: l.returnedQuantity,
            lots: (l.lotAllocations as LotAllocation[]).flatMap((a) => {
              const lot = a.lotId ? lots.get(a.lotId) : undefined;
              return lot
                ? [{ lotNumber: lot.lotNumber, expiryDate: lot.expiryDate, quantity: a.quantity }]
                : [];
            }),
          })),
          tenders: row.tenders.map((t) => ({
            id: t.id,
            method: t.method as SalesInvoice['tenders'][number]['method'],
            amount: t.amount,
            tendered: t.tendered,
            change: t.changeGiven,
            reference: t.reference,
          })),
          totals: {
            lineAmount: i.lineAmountTotal,
            discount: i.discountTotal,
            net: i.netTotal,
            tax: i.taxTotal,
            gross: i.grossTotal,
          },
          paidTotal: i.paidTotal,
          creditAmount: i.creditAmount,
          changeGiven: i.changeGiven,
          cogsTotal: cost ? i.cogsTotal : null,
          returnStatus: allReturned ? 'FULL' : anyReturned ? 'PARTIAL' : 'NONE',
          voided: Boolean(row.voided),
          salespersonUserId: i.salespersonUserId,
          salespersonName: row.salespersonName ?? null,
          exchangeReturnId: i.exchangeReturnId,
          exchangeReturnNumber: row.exchangeReturnNumber ?? null,
          header: receiptHeader(i.headerSnapshot, row.customerName),
          notes: i.notes,
          journalEntryId: i.journalEntryId,
          postedAt: i.postedAt.toISOString(),
        };
      },
      { isolationLevel: 'repeatable read' },
    );
  }
}
