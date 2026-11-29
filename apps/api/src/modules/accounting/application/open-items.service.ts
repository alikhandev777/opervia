import { Injectable } from '@nestjs/common';
import type { OpenItem, OpenItemList } from '@erp/contracts';
import { openItems, parties, type Database, type TransactionContext } from '@erp/db';
import { ExactDecimal, toDecimalString } from '@erp/domain';
import { and, asc, count, eq, sql } from 'drizzle-orm';
import { UnitOfWork } from '../../../core/db/unit-of-work.ts';
import { offsetOf, type PageRequest } from '../../../core/http/pagination.ts';
import type { OrgAuthContext } from '../../../core/security/auth-context.ts';
import { TenantSettingsService } from '../../../core/tenancy/tenant-settings.service.ts';

type Db = Database | TransactionContext;

export interface OpenItemCommand {
  kind: 'AR' | 'AP';
  partyId: string;
  branchId: string | null;
  sourceType: string;
  sourceId: string;
  documentNumber: string;
  reference?: string | null;
  journalEntryId: string;
  documentDate: string;
  dueDate: string;
  /** Signed: positive = obligation in the control account's normal direction; negative = credit. */
  originalAmount: string;
  /** Amount settled at creation (e.g. tenders paid at the POS), same sign as originalAmount. */
  settledAmount?: string;
}

/**
 * AR/AP subledger open items (spec §7). Created only by posting services inside their transaction;
 * there is no client write API. Settlement/allocation arrives with treasury (Phase 5).
 */
@Injectable()
export class OpenItemsService {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly tenant: TenantSettingsService,
  ) {}

  async record(tx: TransactionContext, orgId: string, command: OpenItemCommand) {
    const [row] = await tx
      .insert(openItems)
      .values({
        orgId,
        ...command,
        reference: command.reference ?? null,
        settledAmount: command.settledAmount ?? '0',
        status: new ExactDecimal(command.settledAmount ?? '0').eq(command.originalAmount) ? 'CLOSED' : 'OPEN',
      })
      .returning();
    return row!;
  }

  /** Net outstanding of a party's open items (AR: positive = customer owes us). */
  async outstanding(tx: TransactionContext, orgId: string, kind: 'AR' | 'AP', partyId: string) {
    const [row] = await tx
      .select({ total: sql<string>`coalesce(sum(${openItems.originalAmount} - ${openItems.settledAmount}), 0)` })
      .from(openItems)
      .where(and(eq(openItems.orgId, orgId), eq(openItems.kind, kind), eq(openItems.partyId, partyId), eq(openItems.status, 'OPEN')));
    return new ExactDecimal(row?.total ?? '0');
  }

  /** Locks the open item of a source document. */
  async lockBySource(tx: TransactionContext, orgId: string, sourceType: string, sourceId: string) {
    const [row] = await tx
      .select()
      .from(openItems)
      .where(and(eq(openItems.orgId, orgId), eq(openItems.sourceType, sourceType), eq(openItems.sourceId, sourceId)))
      .for('update');
    return row ?? null;
  }

  /** Applies a settlement (same sign as the item) and closes the item when fully settled. */
  async settle(tx: TransactionContext, orgId: string, id: string, amount: string) {
    const [row] = await tx.select().from(openItems).where(and(eq(openItems.orgId, orgId), eq(openItems.id, id))).for('update');
    if (!row) throw new Error('open item not found');
    const settled = new ExactDecimal(row.settledAmount).plus(amount);
    if (settled.abs().gt(new ExactDecimal(row.originalAmount).abs())) throw new Error('settlement exceeds the open item');
    await tx
      .update(openItems)
      .set({ settledAmount: settled.toFixed(6), status: settled.eq(row.originalAmount) ? 'CLOSED' : 'OPEN', updatedAt: new Date() })
      .where(eq(openItems.id, id));
  }

  async list(
    auth: OrgAuthContext,
    filters: { kind?: 'AR' | 'AP'; partyId?: string; status?: 'OPEN' | 'CLOSED' },
    page: PageRequest,
  ): Promise<OpenItemList> {
    const db: Db = this.uow.db;
    const settings = await this.tenant.get(db, auth.organizationId);
    const where = and(
      eq(openItems.orgId, auth.organizationId),
      auth.branchId ? eq(openItems.branchId, auth.branchId) : undefined,
      filters.kind ? eq(openItems.kind, filters.kind) : undefined,
      filters.partyId ? eq(openItems.partyId, filters.partyId) : undefined,
      filters.status ? eq(openItems.status, filters.status) : undefined,
    );
    const rows = await db
      .select({ item: openItems, partyCode: parties.code, partyName: parties.name })
      .from(openItems)
      .innerJoin(parties, and(eq(parties.orgId, openItems.orgId), eq(parties.id, openItems.partyId)))
      .where(where)
      .orderBy(asc(openItems.dueDate), asc(openItems.id))
      .limit(page.pageSize)
      .offset(offsetOf(page));
    const [total] = await db.select({ n: count() }).from(openItems).where(where);
    const fmt = (v: string) => toDecimalString(new ExactDecimal(v), settings.currencyMinorUnits);
    return {
      items: rows.map(({ item, partyCode, partyName }): OpenItem => ({
        id: item.id,
        kind: item.kind as OpenItem['kind'],
        partyId: item.partyId,
        partyCode,
        partyName,
        sourceType: item.sourceType,
        sourceId: item.sourceId,
        documentNumber: item.documentNumber,
        reference: item.reference,
        documentDate: item.documentDate,
        dueDate: item.dueDate,
        originalAmount: fmt(item.originalAmount),
        settledAmount: fmt(item.settledAmount),
        outstandingAmount: fmt(new ExactDecimal(item.originalAmount).minus(item.settledAmount).toFixed(6)),
        status: item.status as OpenItem['status'],
      })),
      ...page,
      total: Number(total?.n ?? 0),
    };
  }
}
