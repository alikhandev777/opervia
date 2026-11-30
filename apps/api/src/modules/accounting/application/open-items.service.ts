import { Injectable } from '@nestjs/common';
import type { OpenItem, OpenItemList } from '@erp/contracts';
import { openItems, parties, type Database, type TransactionContext } from '@erp/db';
import { ExactDecimal, toDecimalString } from '@erp/domain';
import { and, asc, count, eq, inArray, lt, sql } from 'drizzle-orm';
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
        status: new ExactDecimal(command.settledAmount ?? '0').eq(command.originalAmount)
          ? 'CLOSED'
          : 'OPEN',
      })
      .returning();
    return row!;
  }

  /** Net outstanding of a party's open items (AR: positive = customer owes us). */
  async outstanding(tx: TransactionContext, orgId: string, kind: 'AR' | 'AP', partyId: string) {
    const [row] = await tx
      .select({
        total: sql<string>`coalesce(sum(${openItems.originalAmount} - ${openItems.settledAmount}), 0)`,
      })
      .from(openItems)
      .where(
        and(
          eq(openItems.orgId, orgId),
          eq(openItems.kind, kind),
          eq(openItems.partyId, partyId),
          eq(openItems.status, 'OPEN'),
        ),
      );
    return new ExactDecimal(row?.total ?? '0');
  }

  /** Initial conservative credit policy: positive overdue invoice balances block new credit. */
  async hasOverdueReceivable(tx: TransactionContext, orgId: string, partyId: string, date: string) {
    const [row] = await tx
      .select({ id: openItems.id })
      .from(openItems)
      .where(
        and(
          eq(openItems.orgId, orgId),
          eq(openItems.kind, 'AR'),
          eq(openItems.partyId, partyId),
          eq(openItems.status, 'OPEN'),
          lt(openItems.dueDate, date),
          sql`${openItems.originalAmount} > ${openItems.settledAmount}`,
        ),
      )
      .limit(1);
    return Boolean(row);
  }

  /** Locks the open item of a source document. */
  async lockBySource(tx: TransactionContext, orgId: string, sourceType: string, sourceId: string) {
    const [row] = await tx
      .select()
      .from(openItems)
      .where(
        and(
          eq(openItems.orgId, orgId),
          eq(openItems.sourceType, sourceType),
          eq(openItems.sourceId, sourceId),
        ),
      )
      .for('update');
    return row ?? null;
  }

  /** Applies a settlement (same sign as the item) and closes the item when fully settled. */
  async settle(tx: TransactionContext, orgId: string, id: string, amount: string) {
    const [row] = await tx
      .select()
      .from(openItems)
      .where(and(eq(openItems.orgId, orgId), eq(openItems.id, id)))
      .for('update');
    if (!row) throw new Error('open item not found');
    const settled = new ExactDecimal(row.settledAmount).plus(amount);
    if (settled.abs().gt(new ExactDecimal(row.originalAmount).abs()))
      throw new Error('settlement exceeds the open item');
    await tx
      .update(openItems)
      .set({
        settledAmount: settled.toFixed(6),
        status: settled.eq(row.originalAmount) ? 'CLOSED' : 'OPEN',
        updatedAt: new Date(),
      })
      .where(eq(openItems.id, id));
  }

  /** One open item in the public shape (after posting, inside the caller transaction). */
  async get(db: Db, orgId: string, id: string): Promise<OpenItem | null> {
    const settings = await this.tenant.get(db, orgId);
    const [row] = await db
      .select({ item: openItems, partyCode: parties.code, partyName: parties.name })
      .from(openItems)
      .innerJoin(
        parties,
        and(eq(parties.orgId, openItems.orgId), eq(parties.id, openItems.partyId)),
      )
      .where(and(eq(openItems.orgId, orgId), eq(openItems.id, id)));
    return row ? presentOpenItem(row, settings.currencyMinorUnits) : null;
  }

  /** Locks open items in id order (allocation serialisation). */
  async lockMany(tx: TransactionContext, orgId: string, ids: string[]) {
    if (!ids.length) return [];
    return tx
      .select()
      .from(openItems)
      .where(and(eq(openItems.orgId, orgId), inArray(openItems.id, ids)))
      .orderBy(asc(openItems.id))
      .for('update');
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
      .innerJoin(
        parties,
        and(eq(parties.orgId, openItems.orgId), eq(parties.id, openItems.partyId)),
      )
      .where(where)
      .orderBy(asc(openItems.dueDate), asc(openItems.id))
      .limit(page.pageSize)
      .offset(offsetOf(page));
    const [total] = await db.select({ n: count() }).from(openItems).where(where);
    return {
      items: rows.map((row) => presentOpenItem(row, settings.currencyMinorUnits)),
      ...page,
      total: Number(total?.n ?? 0),
    };
  }
}

function presentOpenItem(
  {
    item,
    partyCode,
    partyName,
  }: { item: typeof openItems.$inferSelect; partyCode: string; partyName: string },
  minor: number,
): OpenItem {
  const fmt = (v: string) => toDecimalString(new ExactDecimal(v), minor);
  return {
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
    outstandingAmount: fmt(
      new ExactDecimal(item.originalAmount).minus(item.settledAmount).toFixed(6),
    ),
    status: item.status as OpenItem['status'],
  };
}
