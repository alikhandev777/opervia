import { Injectable } from '@nestjs/common';
import type { SessionInfo, Tenant, TenantDetail, TenantList } from '@erp/contracts';
import { ExactDecimal } from '@erp/domain';
import type { TransactionContext } from '@erp/db';
import type { FastifyReply } from 'fastify';
import { UnitOfWork } from '../../../core/db/unit-of-work.ts';
import { AppError } from '../../../core/errors/app-error.ts';
import type { PageRequest } from '../../../core/http/pagination.ts';
import { AuditService } from '../../../core/platform/audit.service.ts';
import type { AuthContext, SessionClientInfo } from '../../../core/security/auth-context.ts';
import { ImpersonationService } from '../../auth/public.ts';
import { OrganizationRepository } from '../../organization/public.ts';
import { PlatformAdminRepository } from '../infrastructure/platform-admin.repository.ts';
import { presentPlan } from './plans.service.ts';

type TenantRow = NonNullable<Awaited<ReturnType<PlatformAdminRepository['getTenant']>>>;

export function presentTenant(row: TenantRow): Tenant {
  return {
    id: row.org.id,
    code: row.org.code,
    name: row.org.name,
    baseCurrency: row.org.baseCurrency,
    timezone: row.org.timezone,
    status: row.account.suspendedAt ? 'SUSPENDED' : 'ACTIVE',
    plan: row.plan,
    activeUsers: Number(row.activeUsers),
    activeBranches: Number(row.activeBranches),
    suspendedAt: row.account.suspendedAt?.toISOString() ?? null,
    suspensionReason: row.account.suspensionReason,
    createdAt: row.org.createdAt.toISOString(),
    version: row.account.version,
  };
}

@Injectable()
export class TenantsService {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly repository: PlatformAdminRepository,
    private readonly organizations: OrganizationRepository,
    private readonly impersonation: ImpersonationService,
    private readonly audit: AuditService,
  ) {}

  async list(
    filters: { status?: 'ACTIVE' | 'SUSPENDED'; q?: string },
    page: PageRequest,
  ): Promise<TenantList> {
    const { rows, total } = await this.repository.listTenants(this.uow.db, filters, page);
    return { items: rows.map(presentTenant), ...page, total };
  }

  async get(orgId: string): Promise<TenantDetail> {
    const db = this.uow.db;
    const row = await this.repository.getTenant(db, orgId);
    if (!row) throw AppError.notFound('Tenant');
    const members = await this.repository.tenantMembers(db, orgId);
    const plan = await this.repository.getPlan(db, row.account.planId);
    if (!plan) throw AppError.notFound('Plan');
    const usage = await this.repository.resourceUsage(db, orgId);
    return {
      tenant: presentTenant(row),
      subscription: {
        plan: presentPlan(plan.plan, plan.tenantCount),
        trialEndsAt: row.account.trialEndsAt?.toISOString() ?? null,
        ...usage,
        dailyTransactions: await this.repository.dailyOperations(db, orgId),
      },
      members: members.map((m) => ({
        userId: m.userId,
        email: m.email,
        displayName: m.displayName,
        membershipStatus: m.membershipStatus as 'ACTIVE' | 'INACTIVE',
        roles: [...m.roles].sort(),
      })),
    };
  }

  /** Re-reads the tenant inside the transaction after a change. */
  private async reload(tx: TransactionContext, orgId: string): Promise<Tenant> {
    const row = await this.repository.getTenant(tx, orgId);
    if (!row) throw AppError.notFound('Tenant');
    return presentTenant(row);
  }

  private async lockForChange(tx: TransactionContext, orgId: string, version: number) {
    const account = await this.repository.lockAccount(tx, orgId);
    if (!account) throw AppError.notFound('Tenant');
    if (account.version !== version) throw AppError.staleVersion();
    return account;
  }

  suspend(auth: AuthContext, orgId: string, input: { reason: string; version: number }) {
    return this.uow.run(async (tx) => {
      const account = await this.lockForChange(tx, orgId, input.version);
      if (account.suspendedAt) {
        throw AppError.unprocessable(
          'TENANT_ALREADY_SUSPENDED',
          'The tenant is already suspended.',
        );
      }
      const reason = input.reason.trim();
      const updated = await this.repository.updateAccount(tx, orgId, input.version, {
        suspendedAt: new Date(),
        suspensionReason: reason,
      });
      if (!updated) throw AppError.staleVersion();
      await this.organizations.setOrganizationStatus(tx, orgId, 'INACTIVE');
      await this.audit.record(tx, {
        orgId,
        actorUserId: auth.userId,
        action: 'platform.tenant_suspended',
        entityType: 'organization',
        entityId: orgId,
        reason,
        correlationId: auth.requestId ?? null,
        before: { status: 'ACTIVE' },
        after: { status: 'SUSPENDED' },
      });
      return this.reload(tx, orgId);
    });
  }

  reactivate(auth: AuthContext, orgId: string, input: { version: number }) {
    return this.uow.run(async (tx) => {
      const account = await this.lockForChange(tx, orgId, input.version);
      if (!account.suspendedAt) {
        throw AppError.unprocessable('TENANT_NOT_SUSPENDED', 'The tenant is not suspended.');
      }
      const updated = await this.repository.updateAccount(tx, orgId, input.version, {
        suspendedAt: null,
        suspensionReason: null,
      });
      if (!updated) throw AppError.staleVersion();
      await this.organizations.setOrganizationStatus(tx, orgId, 'ACTIVE');
      await this.audit.record(tx, {
        orgId,
        actorUserId: auth.userId,
        action: 'platform.tenant_reactivated',
        entityType: 'organization',
        entityId: orgId,
        correlationId: auth.requestId ?? null,
        before: { status: 'SUSPENDED', suspensionReason: account.suspensionReason },
        after: { status: 'ACTIVE' },
      });
      return this.reload(tx, orgId);
    });
  }

  changePlan(auth: AuthContext, orgId: string, input: { planId: string; version: number }) {
    return this.uow.run(async (tx) => {
      const account = await this.lockForChange(tx, orgId, input.version);
      const plan = await this.repository.getPlan(tx, input.planId);
      if (!plan) {
        throw AppError.unprocessable('PLAN_NOT_FOUND', 'The plan does not exist.', [
          { field: 'body.planId', code: 'not_found', message: 'Unknown plan.' },
        ]);
      }
      if (plan.plan.status !== 'ACTIVE') {
        throw AppError.unprocessable('PLAN_INACTIVE', `The ${plan.plan.name} plan is inactive.`);
      }
      if (plan.plan.supersededAt) {
        throw AppError.unprocessable(
          'PLAN_SUPERSEDED',
          `This revision of the ${plan.plan.name} plan was replaced. Choose the current revision.`,
        );
      }
      if (plan.plan.pricingModel === 'USAGE') {
        throw AppError.unprocessable(
          'USAGE_PLAN_NOT_ASSIGNABLE',
          "Usage plans are priced from the customer's own selection at sign-up and cannot be assigned directly.",
        );
      }
      const [users, branches] = await Promise.all([
        this.repository.activeUserCount(tx, orgId),
        this.repository.activeBranchCount(tx, orgId),
      ]);
      if (
        (plan.plan.maxUsers !== null && users > plan.plan.maxUsers) ||
        (plan.plan.maxBranches !== null && branches > plan.plan.maxBranches)
      ) {
        throw AppError.unprocessable(
          'PLAN_LIMIT_EXCEEDED',
          `The tenant has ${users} active users and ${branches} active branches, more than the ${plan.plan.name} plan allows.`,
        );
      }
      const usage = await this.repository.resourceUsage(tx, orgId);
      if (
        (plan.plan.maxParties !== null && usage.parties > plan.plan.maxParties) ||
        (plan.plan.maxStorageMb !== null && usage.storageBytes > plan.plan.maxStorageMb * 1048576)
      ) {
        throw AppError.unprocessable(
          'PLAN_LIMIT_EXCEEDED',
          'The tenant exceeds the party or storage allowance for this plan.',
        );
      }
      const before = await this.repository.getTenant(tx, orgId);
      const updated = await this.repository.updateAccount(tx, orgId, account.version, {
        planId: plan.plan.id,
        trialEndsAt:
          plan.plan.trialDays &&
          (plan.plan.monthlyPrice === null || new ExactDecimal(plan.plan.monthlyPrice).isZero())
            ? new Date(Date.now() + plan.plan.trialDays * 86400000)
            : null,
      });
      if (!updated) throw AppError.staleVersion();
      await this.audit.record(tx, {
        orgId,
        actorUserId: auth.userId,
        action: 'platform.tenant_plan_changed',
        entityType: 'organization',
        entityId: orgId,
        correlationId: auth.requestId ?? null,
        before: { plan: before?.plan.code ?? null },
        after: { plan: plan.plan.code },
      });
      return this.reload(tx, orgId);
    });
  }

  async startImpersonation(
    auth: AuthContext,
    orgId: string,
    input: { userId: string | null; reason: string },
    client: SessionClientInfo,
    reply: FastifyReply,
  ): Promise<SessionInfo> {
    const db = this.uow.db;
    const tenant = await this.repository.getTenant(db, orgId);
    if (!tenant) throw AppError.notFound('Tenant');
    if (tenant.account.suspendedAt) {
      throw AppError.unprocessable(
        'TENANT_SUSPENDED',
        'Reactivate the tenant before viewing its workspace.',
      );
    }
    const userId = await this.repository.impersonationTarget(db, orgId, input.userId);
    if (!userId) {
      throw input.userId
        ? AppError.unprocessable(
            'MEMBER_NOT_FOUND',
            'The user is not an active member of this tenant.',
          )
        : AppError.unprocessable('NO_OWNER', 'The tenant has no active owner to view as.');
    }
    return this.impersonation.start(auth, { orgId, userId }, input.reason, client, reply);
  }

  endImpersonation(
    auth: AuthContext,
    client: SessionClientInfo,
    reply: FastifyReply,
  ): Promise<SessionInfo> {
    return this.impersonation.end(auth, client, reply);
  }
}
