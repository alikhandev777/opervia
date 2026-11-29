import { Injectable } from '@nestjs/common';
import type { OpenItem, OpenItemList } from '@erp/contracts';
import { openItems, parties, type Database, type TransactionContext } from '@erp/db';
import { ExactDecimal, toDecimalString } from '@erp/domain';
import { and, asc, count, eq } from 'drizzle-orm';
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
      .values({ orgId, ...command, reference: command.reference ?? null })
      .returning();
    return row!;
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
