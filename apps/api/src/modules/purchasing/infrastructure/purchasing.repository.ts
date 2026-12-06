import { Injectable } from '@nestjs/common';
import {
  purchaseOrders,
  goodsReceipts,
  goodsReceiptLines,
  purchaseInvoices,
  purchaseReturns,
  parties,
  creditTerms,
  vendorProfiles,
  type Database,
  type TransactionContext,
} from '@erp/db';
import type { PurchaseDocumentList } from '@erp/contracts';
import { and, asc, count, desc, eq, gte, ilike, lte, or, sql } from 'drizzle-orm';
import type { OrgAuthContext } from '../../../core/security/auth-context.ts';
import { likePattern, offsetOf, pageRequest } from '../../../core/http/pagination.ts';
import { AppError } from '../../../core/errors/app-error.ts';

export type Db = Database | TransactionContext;
export type HeaderTable =
  typeof purchaseOrders | typeof goodsReceipts | typeof purchaseInvoices | typeof purchaseReturns;
export function scoped(table: HeaderTable, auth: OrgAuthContext, id?: string) {
  return and(
    eq(table.orgId, auth.organizationId),
    auth.branchId ? eq(table.branchId, auth.branchId) : undefined,
    id ? eq(table.id, id) : undefined,
  );
}

@Injectable()
export class PurchasingRepository {
  async vendor(db: Db, orgId: string, id: string) {
    const [row] = await db
      .select({
        id: parties.id,
        name: parties.name,
        status: parties.status,
        days: creditTerms.netDays,
      })
      .from(parties)
      .innerJoin(
        vendorProfiles,
        and(eq(vendorProfiles.orgId, parties.orgId), eq(vendorProfiles.partyId, parties.id)),
      )
      .leftJoin(
        creditTerms,
        and(eq(creditTerms.orgId, parties.orgId), eq(creditTerms.id, vendorProfiles.creditTermId)),
      )
      .where(and(eq(parties.orgId, orgId), eq(parties.id, id), eq(parties.isVendor, true)));
    if (!row)
      throw AppError.unprocessable('VENDOR_NOT_FOUND', 'Select a vendor in this organization.');
    return row;
  }

  async list(
    db: Db,
    table: HeaderTable,
    auth: OrgAuthContext,
    filters: {
      status?: string;
      vendorId?: string;
      q?: string;
      fromDate?: string;
      toDate?: string;
      page?: number;
      pageSize?: number;
    },
  ): Promise<PurchaseDocumentList> {
    const page = pageRequest(filters);
    const term = filters.q ? likePattern(filters.q, 'contains') : null;
    const where = and(
      scoped(table, auth),
      filters.status ? eq(table.status, filters.status) : undefined,
      filters.vendorId ? eq(table.vendorId, filters.vendorId) : undefined,
      filters.fromDate ? gte(table.businessDate, filters.fromDate) : undefined,
      filters.toDate ? lte(table.businessDate, filters.toDate) : undefined,
      term
        ? or(
            ilike(table.documentNumber, term),
            ilike(parties.name, term),
            ilike(table.reference, term),
          )
        : undefined,
    );
    const vendorJoin = and(eq(parties.orgId, table.orgId), eq(parties.id, table.vendorId));
    const totalAmount =
      table === purchaseInvoices
        ? purchaseInvoices.grossTotal
        : table === purchaseReturns
          ? purchaseReturns.creditTotal
          : table === goodsReceipts
            ? // Same as the GRN screen: received quantity × (price − discount) + typed tax.
              sql<string | null>`(select trim_scale(round(sum(${goodsReceiptLines.receivedQuantity} * (${goodsReceiptLines.unitPrice} - ${goodsReceiptLines.discount}) + coalesce(${goodsReceiptLines.taxAmount}, 0)), 6))::text from ${goodsReceiptLines} where ${goodsReceiptLines.orgId} = ${goodsReceipts.orgId} and ${goodsReceiptLines.goodsReceiptId} = ${goodsReceipts.id})`
            : sql<string | null>`null`;
    const rows = await db
      .select({
        id: table.id,
        documentNumber: table.documentNumber,
        vendorId: table.vendorId,
        vendorName: parties.name,
        businessDate: table.businessDate,
        status: table.status,
        reference: table.reference,
        total: totalAmount,
      })
      .from(table)
      .innerJoin(parties, vendorJoin)
      .where(where)
      .orderBy(desc(table.businessDate), desc(table.createdAt), asc(table.id))
      .limit(page.pageSize)
      .offset(offsetOf(page));
    const [total] = await db
      .select({ n: count() })
      .from(table)
      .innerJoin(parties, vendorJoin)
      .where(where);
    return { items: rows, ...page, total: total?.n ?? 0 };
  }
}
