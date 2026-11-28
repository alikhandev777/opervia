import { Controller, Injectable, Module } from '@nestjs/common';
import type { AuditEvent, AuditEventList } from '@erp/contracts';
import { auditEvents } from '@erp/db';
import { and, count, desc, eq } from 'drizzle-orm';
import { ContractInput } from '../../core/contract/contract-input.decorator.ts';
import { ContractRoute } from '../../core/contract/contract-route.decorator.ts';
import type { OperationInput } from '../../core/contract/contract-types.ts';
import { UnitOfWork } from '../../core/db/unit-of-work.ts';
import { offsetOf, pageRequest } from '../../core/http/pagination.ts';
import { CurrentAuth, type OrgAuthContext } from '../../core/security/auth-context.ts';
import { UsersModule, UsersRepository } from '../users/public.ts';

/** Audit trail queries (writes go through core AuditService). Scoped to the active organization. */
@Injectable()
export class AuditQueryService {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly users: UsersRepository,
  ) {}

  async list(
    auth: OrgAuthContext,
    filters: { entityType?: string; entityId?: string; action?: string },
    page: { page: number; pageSize: number },
  ): Promise<AuditEventList> {
    const db = this.uow.db;
    const where = and(
      eq(auditEvents.orgId, auth.organizationId),
      filters.entityType ? eq(auditEvents.entityType, filters.entityType) : undefined,
      filters.entityId ? eq(auditEvents.entityId, filters.entityId) : undefined,
      filters.action ? eq(auditEvents.action, filters.action) : undefined,
    );
    const rows = await db
      .select()
      .from(auditEvents)
      .where(where)
      .orderBy(desc(auditEvents.occurredAt), desc(auditEvents.id))
      .limit(page.pageSize)
      .offset(offsetOf(page));
    const [totalRow] = await db.select({ n: count() }).from(auditEvents).where(where);
    const names = await this.users.displayNames(db, [
      ...new Set(rows.flatMap((r) => (r.actorUserId ? [r.actorUserId] : []))),
    ]);
    const items: AuditEvent[] = rows.map((r) => ({
      id: r.id,
      occurredAt: r.occurredAt.toISOString(),
      action: r.action,
      entityType: r.entityType,
      entityId: r.entityId,
      actor: r.actorUserId
        ? { id: r.actorUserId, displayName: names.get(r.actorUserId) ?? 'Unknown user' }
        : null,
      branchId: r.branchId,
      reason: r.reason,
      correlationId: r.correlationId,
      before: (r.before as Record<string, unknown> | null) ?? null,
      after: (r.after as Record<string, unknown> | null) ?? null,
      metadata: (r.metadata as Record<string, unknown> | null) ?? null,
    }));
    return { items, ...page, total: Number(totalRow?.n ?? 0) };
  }
}

@Controller()
export class AuditController {
  constructor(private readonly audit: AuditQueryService) {}

  @ContractRoute('listAuditEvents')
  listAuditEvents(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'listAuditEvents'>,
  ): Promise<AuditEventList> {
    const { entityType, entityId, action } = input.query;
    return this.audit.list(
      auth,
      {
        ...(entityType ? { entityType } : {}),
        ...(entityId ? { entityId } : {}),
        ...(action ? { action } : {}),
      },
      pageRequest(input.query),
    );
  }
}

@Module({ imports: [UsersModule], controllers: [AuditController], providers: [AuditQueryService] })
export class AuditModule {}
