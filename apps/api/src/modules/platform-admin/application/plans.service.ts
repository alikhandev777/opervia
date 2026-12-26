import { Injectable } from '@nestjs/common';
import type { SubscriptionPlan, SubscriptionPlanList } from '@erp/contracts';
import { PLAN_MODULES, type SubscriptionPlanRow } from '@erp/db';
import { isPgError, PG } from '../../../core/db/pg-errors.ts';
import { UnitOfWork } from '../../../core/db/unit-of-work.ts';
import { AppError } from '../../../core/errors/app-error.ts';
import type { PageRequest } from '../../../core/http/pagination.ts';
import { AuditService } from '../../../core/platform/audit.service.ts';
import type { AuthContext } from '../../../core/security/auth-context.ts';
import { PlatformAdminRepository } from '../infrastructure/platform-admin.repository.ts';

type Module = SubscriptionPlan['modules'][number];
type PlanStatus = 'ACTIVE' | 'INACTIVE';

const orderModules = (modules: readonly string[]) =>
  PLAN_MODULES.filter((m) => modules.includes(m)) as Module[];

export function presentPlan(plan: SubscriptionPlanRow, tenantCount: number): SubscriptionPlan {
  return {
    id: plan.id,
    code: plan.code,
    name: plan.name,
    description: plan.description,
    monthlyPrice: plan.monthlyPrice,
    currency: plan.currency,
    trialDays: plan.trialDays,
    paymentInstructions: plan.paymentInstructions,
    status: plan.status as PlanStatus,
    isDefault: plan.isDefault,
    maxUsers: plan.maxUsers,
    maxBranches: plan.maxBranches,
    modules: orderModules(plan.modules),
    tenantCount: Number(tenantCount),
    createdAt: plan.createdAt.toISOString(),
    updatedAt: plan.updatedAt.toISOString(),
    version: plan.version,
  };
}

const auditPlan = (p: SubscriptionPlan) => ({
  code: p.code,
  name: p.name,
  status: p.status,
  isDefault: p.isDefault,
  maxUsers: p.maxUsers,
  maxBranches: p.maxBranches,
  modules: p.modules,
});

function validateCommercial(input: { monthlyPrice?: string | null; trialDays?: number | null }) {
  if (input.trialDays != null && input.monthlyPrice != null) {
    throw AppError.unprocessable(
      'INVALID_PLAN_PRICE',
      'A trial plan cannot also have a monthly price.',
    );
  }
  if (input.monthlyPrice != null && !/[1-9]/.test(input.monthlyPrice)) {
    throw AppError.unprocessable('INVALID_PLAN_PRICE', 'A paid plan must have a positive price.');
  }
}

/** Lowering a limit below current usage would strand tenants over their plan. */
const lowered = (next: number | null | undefined, current: number | null) =>
  next !== undefined && next !== null && (current === null || next < current);

@Injectable()
export class PlansService {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly repository: PlatformAdminRepository,
    private readonly audit: AuditService,
  ) {}

  async publicList() {
    const rows = await this.repository.publicPlans(this.uow.db);
    return { items: rows.map((row) => ({ ...row, modules: orderModules(row.modules) })) };
  }

  async list(status: PlanStatus | undefined, page: PageRequest): Promise<SubscriptionPlanList> {
    const { rows, total } = await this.repository.listPlans(this.uow.db, status, page);
    return { items: rows.map((r) => presentPlan(r.plan, r.tenantCount)), ...page, total };
  }

  create(
    auth: AuthContext,
    input: {
      code: string;
      name: string;
      monthlyPrice?: string | null;
      currency?: string;
      trialDays?: number | null;
      paymentInstructions?: string | null;
      description?: string | null;
      maxUsers: number | null;
      maxBranches: number | null;
      modules: string[];
    },
  ): Promise<SubscriptionPlan> {
    return this.uow.run(async (tx) => {
      let row;
      try {
        validateCommercial(input);
        row = await this.repository.insertPlan(tx, {
          monthlyPrice: input.monthlyPrice ?? null,
          currency: input.currency ?? 'PKR',
          trialDays: input.trialDays ?? null,
          paymentInstructions: input.paymentInstructions?.trim() || null,
          code: input.code,
          name: input.name.trim(),
          description: input.description?.trim() || null,
          maxUsers: input.maxUsers,
          maxBranches: input.maxBranches,
          modules: orderModules(input.modules),
        });
      } catch (error) {
        if (isPgError(error, PG.uniqueViolation, 'subscription_plans_code_uq')) {
          throw AppError.conflict('DUPLICATE_CODE', `Plan code "${input.code}" is already used.`);
        }
        throw error;
      }
      const plan = presentPlan(row, 0);
      await this.audit.record(tx, {
        orgId: null,
        actorUserId: auth.userId,
        action: 'platform.plan_created',
        entityType: 'subscription_plan',
        entityId: plan.id,
        correlationId: auth.requestId ?? null,
        after: auditPlan(plan),
      });
      return plan;
    });
  }

  update(
    auth: AuthContext,
    id: string,
    input: {
      name?: string;
      monthlyPrice?: string | null;
      currency?: string;
      trialDays?: number | null;
      paymentInstructions?: string | null;
      description?: string | null;
      maxUsers?: number | null;
      maxBranches?: number | null;
      modules?: string[];
      status?: PlanStatus;
      isDefault?: true;
      version: number;
    },
  ): Promise<SubscriptionPlan> {
    return this.uow.run(async (tx) => {
      const current = await this.repository.getPlan(tx, id, true);
      if (!current) throw AppError.notFound('Subscription plan');
      if (current.plan.version !== input.version) throw AppError.staleVersion();
      validateCommercial({ ...current.plan, ...input });
      const becomesDefault = input.isDefault === true || current.plan.isDefault;
      if (input.status === 'INACTIVE' && becomesDefault) {
        throw AppError.unprocessable(
          'DEFAULT_PLAN_REQUIRED',
          'The default plan must stay active. Make another plan the default first.',
        );
      }
      if (
        lowered(input.maxUsers, current.plan.maxUsers) ||
        lowered(input.maxBranches, current.plan.maxBranches)
      ) {
        await this.repository.lockAccountsOnPlan(tx, id);
        const peak = await this.repository.planPeakUsage(tx, id);
        const tooManyUsers =
          input.maxUsers !== undefined && input.maxUsers !== null && peak.users > input.maxUsers;
        const tooManyBranches =
          input.maxBranches !== undefined &&
          input.maxBranches !== null &&
          peak.branches > input.maxBranches;
        if (tooManyUsers || tooManyBranches) {
          throw AppError.unprocessable(
            'PLAN_LIMIT_EXCEEDED',
            `A tenant on this plan already has ${tooManyUsers ? `${peak.users} active users` : `${peak.branches} active branches`}, above the new limit.`,
          );
        }
      }
      if (input.isDefault === true && !current.plan.isDefault) {
        await this.repository.clearDefaultPlan(tx, id);
      }
      const row = await this.repository.updatePlan(tx, id, input.version, {
        ...(input.monthlyPrice !== undefined ? { monthlyPrice: input.monthlyPrice } : {}),
        ...(input.currency !== undefined ? { currency: input.currency } : {}),
        ...(input.trialDays !== undefined ? { trialDays: input.trialDays } : {}),
        ...(input.paymentInstructions !== undefined
          ? { paymentInstructions: input.paymentInstructions?.trim() || null }
          : {}),
        ...(input.name !== undefined ? { name: input.name.trim() } : {}),
        ...(input.description !== undefined
          ? { description: input.description?.trim() || null }
          : {}),
        ...(input.maxUsers !== undefined ? { maxUsers: input.maxUsers } : {}),
        ...(input.maxBranches !== undefined ? { maxBranches: input.maxBranches } : {}),
        ...(input.modules !== undefined ? { modules: orderModules(input.modules) } : {}),
        ...(input.status !== undefined ? { status: input.status } : {}),
        ...(input.isDefault === true ? { isDefault: true } : {}),
      });
      if (!row) throw AppError.staleVersion();
      const before = presentPlan(current.plan, current.tenantCount);
      const after = presentPlan(row, current.tenantCount);
      await this.audit.record(tx, {
        orgId: null,
        actorUserId: auth.userId,
        action: 'platform.plan_updated',
        entityType: 'subscription_plan',
        entityId: id,
        correlationId: auth.requestId ?? null,
        before: auditPlan(before),
        after: auditPlan(after),
      });
      return after;
    });
  }
}
