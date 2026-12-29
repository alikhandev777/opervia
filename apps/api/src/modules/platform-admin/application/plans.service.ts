import { Injectable } from '@nestjs/common';
import type {
  CreateSubscriptionPlanRequest,
  UpdateSubscriptionPlanRequest,
  SubscriptionPlan,
  SubscriptionPlanList,
  PublicPlanList,
} from '@erp/contracts';
import { ExactDecimal } from '@erp/domain';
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
    normalPrice: plan.normalPrice,
    billingInterval: plan.billingInterval as SubscriptionPlan['billingInterval'],
    isPublic: plan.isPublic,
    maxParties: plan.maxParties,
    maxDailyTransactions: plan.maxDailyTransactions,
    maxStorageMb: plan.maxStorageMb,
    currency: plan.currency,
    trialDays: plan.trialDays,
    paymentInstructions: plan.paymentInstructions,
    status: plan.status as PlanStatus,
    isDefault: plan.isDefault,
    pricingModel: plan.pricingModel as SubscriptionPlan['pricingModel'],
    ...(plan.usagePricing
      ? { usagePricing: plan.usagePricing as NonNullable<SubscriptionPlan['usagePricing']> }
      : {}),
    maxUsers: plan.maxUsers,
    maxBranches: plan.maxBranches,
    modules: orderModules(plan.modules),
    tenantCount: Number(tenantCount),
    createdAt: plan.createdAt.toISOString(),
    updatedAt: plan.updatedAt.toISOString(),
    version: plan.version,
    revision: plan.revision,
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
  monthlyPrice: p.monthlyPrice,
  normalPrice: p.normalPrice,
  currency: p.currency,
  billingInterval: p.billingInterval,
  trialDays: p.trialDays,
  isPublic: p.isPublic,
  maxParties: p.maxParties,
  maxDailyTransactions: p.maxDailyTransactions,
  maxStorageMb: p.maxStorageMb,
});

function validateCommercial(
  input: Pick<
    CreateSubscriptionPlanRequest,
    'monthlyPrice' | 'normalPrice' | 'trialDays' | 'isPublic' | 'paymentInstructions'
  > & { pricingModel?: string },
) {
  if (input.pricingModel === 'USAGE') {
    if (input.monthlyPrice != null || input.normalPrice != null) {
      throw AppError.unprocessable(
        'INVALID_PLAN_PRICE',
        'Usage plans are priced per item; they have no fixed or normal price.',
      );
    }
    if (input.isPublic && !input.trialDays && !input.paymentInstructions?.trim()) {
      throw AppError.unprocessable(
        'INVALID_PLAN_PRICE',
        'Website usage plans need a trial or payment instructions.',
      );
    }
    return;
  }
  if (
    input.normalPrice != null &&
    new ExactDecimal(input.normalPrice).lte(input.monthlyPrice ?? '0')
  ) {
    throw AppError.unprocessable(
      'INVALID_PLAN_PRICE',
      'The normal price must exceed the selling price.',
    );
  }
  if (
    input.isPublic &&
    !input.trialDays &&
    (input.monthlyPrice == null ||
      (new ExactDecimal(input.monthlyPrice).gt(0) && !input.paymentInstructions?.trim()))
  ) {
    throw AppError.unprocessable(
      'INVALID_PLAN_PRICE',
      'Website plans need a free price, a trial, or a price with payment instructions.',
    );
  }
}

@Injectable()
export class PlansService {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly repository: PlatformAdminRepository,
    private readonly audit: AuditService,
  ) {}

  async publicList(): Promise<PublicPlanList> {
    const rows = await this.repository.publicPlans(this.uow.db);
    return {
      items: rows.map(({ usagePricing, pricingModel, ...row }) => ({
        ...row,
        pricingModel: pricingModel as 'FIXED' | 'USAGE',
        ...(usagePricing
          ? { usagePricing: usagePricing as NonNullable<SubscriptionPlan['usagePricing']> }
          : {}),
        billingInterval: row.billingInterval as 'MONTH' | 'YEAR',
        modules: orderModules(row.modules),
      })),
    };
  }

  async list(status: PlanStatus | undefined, page: PageRequest): Promise<SubscriptionPlanList> {
    const { rows, total } = await this.repository.listPlans(this.uow.db, status, page);
    return { items: rows.map((r) => presentPlan(r.plan, r.tenantCount)), ...page, total };
  }

  create(auth: AuthContext, input: CreateSubscriptionPlanRequest): Promise<SubscriptionPlan> {
    return this.uow.run(async (tx) => {
      let row;
      try {
        const usage = input.pricingModel === 'USAGE';
        if (usage !== Boolean(input.usagePricing)) {
          throw AppError.unprocessable(
            'INVALID_USAGE_PRICING',
            usage
              ? 'Usage plans need per-item prices.'
              : 'Per-item prices are only for usage plans.',
          );
        }
        validateCommercial(input);
        row = await this.repository.insertPlan(tx, {
          pricingModel: usage ? 'USAGE' : 'FIXED',
          usagePricing: input.usagePricing ?? null,
          monthlyPrice: usage ? null : (input.monthlyPrice ?? null),
          normalPrice: usage ? null : (input.normalPrice ?? null),
          billingInterval: input.billingInterval ?? 'MONTH',
          isPublic: input.isPublic ?? false,
          maxParties: usage ? null : (input.maxParties ?? null),
          maxDailyTransactions: usage ? null : (input.maxDailyTransactions ?? null),
          maxStorageMb: usage ? null : (input.maxStorageMb ?? null),
          currency: input.currency ?? 'PKR',
          trialDays: input.trialDays ?? null,
          paymentInstructions: input.paymentInstructions?.trim() || null,
          code: input.code,
          name: input.name.trim(),
          description: input.description?.trim() || null,
          // A usage plan's limits and modules come from each customer's own choice.
          maxUsers: usage ? null : input.maxUsers,
          maxBranches: usage ? null : input.maxBranches,
          modules: orderModules(usage ? PLAN_MODULES : input.modules),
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

  /**
   * Plans are versioned. Changing price, limits, modules or any other commercial term retires the
   * current revision and publishes a new one, so tenants keep the terms they subscribed to until an
   * administrator moves them. Listing, default and status changes apply to the current revision.
   */
  update(
    auth: AuthContext,
    id: string,
    input: UpdateSubscriptionPlanRequest,
  ): Promise<SubscriptionPlan> {
    return this.uow.run(async (tx) => {
      const current = await this.repository.getPlan(tx, id, true);
      if (!current) throw AppError.notFound('Subscription plan');
      const plan = current.plan;
      if (plan.version !== input.version) throw AppError.staleVersion();
      if (plan.supersededAt) {
        throw AppError.conflict(
          'PLAN_SUPERSEDED',
          'A newer revision of this plan exists. Reload the plans page and edit the current revision.',
        );
      }
      if (plan.parentPlanId && (input.isPublic === true || input.isDefault === true)) {
        throw AppError.unprocessable(
          'SNAPSHOT_PLAN_PRIVATE',
          "A customer's custom plan cannot be listed or made the default.",
        );
      }
      const usagePlan = plan.pricingModel === 'USAGE';
      if (input.pricingModel !== undefined && input.pricingModel !== plan.pricingModel) {
        throw AppError.unprocessable(
          'PRICING_MODEL_FIXED',
          'A plan cannot switch between fixed and usage pricing. Create a new plan.',
        );
      }
      if (input.usagePricing && !usagePlan) {
        throw AppError.unprocessable(
          'INVALID_USAGE_PRICING',
          'Per-item prices are only for usage plans.',
        );
      }
      if (usagePlan && (input.isDefault === true || input.monthlyPrice != null)) {
        throw AppError.unprocessable(
          'INVALID_PLAN_PRICE',
          'A usage plan is priced per item and cannot be the default plan.',
        );
      }
      validateCommercial({ ...plan, ...input });
      const becomesDefault = input.isDefault === true || plan.isDefault;
      if (input.status === 'INACTIVE' && becomesDefault) {
        throw AppError.unprocessable(
          'DEFAULT_PLAN_REQUIRED',
          'The default plan must stay active. Make another plan the default first.',
        );
      }
      // Commercial terms: any real change publishes a new revision.
      const trimmed = (value: string | null | undefined) =>
        value === undefined ? undefined : value?.trim() || null;
      const terms: Record<string, unknown> = {
        ...(input.name !== undefined ? { name: input.name.trim() } : {}),
        ...(input.description !== undefined ? { description: trimmed(input.description) } : {}),
        ...(input.normalPrice !== undefined ? { normalPrice: input.normalPrice } : {}),
        ...(input.billingInterval !== undefined ? { billingInterval: input.billingInterval } : {}),
        ...(input.maxParties !== undefined ? { maxParties: input.maxParties } : {}),
        ...(input.maxDailyTransactions !== undefined
          ? { maxDailyTransactions: input.maxDailyTransactions }
          : {}),
        ...(input.maxStorageMb !== undefined ? { maxStorageMb: input.maxStorageMb } : {}),
        ...(input.monthlyPrice !== undefined ? { monthlyPrice: input.monthlyPrice } : {}),
        ...(input.currency !== undefined ? { currency: input.currency } : {}),
        ...(input.trialDays !== undefined ? { trialDays: input.trialDays } : {}),
        ...(input.paymentInstructions !== undefined
          ? { paymentInstructions: trimmed(input.paymentInstructions) }
          : {}),
        ...(input.maxUsers !== undefined ? { maxUsers: input.maxUsers } : {}),
        ...(input.maxBranches !== undefined ? { maxBranches: input.maxBranches } : {}),
        ...(input.modules !== undefined && !usagePlan
          ? { modules: orderModules(input.modules) }
          : {}),
        ...(input.usagePricing ? { usagePricing: input.usagePricing } : {}),
      };
      const record = plan as unknown as Record<string, unknown>;
      const termsChanged = Object.entries(terms).some(
        ([key, value]) => JSON.stringify(value) !== JSON.stringify(record[key]),
      );
      const flags = {
        ...(input.isPublic !== undefined ? { isPublic: input.isPublic } : {}),
        ...(input.status !== undefined ? { status: input.status } : {}),
        ...(input.isDefault === true ? { isDefault: true } : {}),
      };
      if (input.isDefault === true && !plan.isDefault) {
        await this.repository.clearDefaultPlan(tx, id);
      }
      let row;
      if (termsChanged) {
        const retired = await this.repository.supersedePlan(tx, id, input.version);
        if (!retired) throw AppError.staleVersion();
        const next = { ...plan, ...terms, ...flags } as SubscriptionPlanRow;
        row = await this.repository.insertPlan(tx, {
          code: plan.code,
          name: next.name,
          description: next.description,
          normalPrice: next.normalPrice,
          billingInterval: next.billingInterval,
          isPublic: next.isPublic,
          maxParties: next.maxParties,
          maxDailyTransactions: next.maxDailyTransactions,
          maxStorageMb: next.maxStorageMb,
          monthlyPrice: next.monthlyPrice,
          currency: next.currency,
          trialDays: next.trialDays,
          paymentInstructions: next.paymentInstructions,
          maxUsers: next.maxUsers,
          maxBranches: next.maxBranches,
          modules: next.modules,
          pricingModel: next.pricingModel as 'FIXED' | 'USAGE',
          usagePricing: next.usagePricing,
          parentPlanId: plan.parentPlanId,
          status: next.status as PlanStatus,
          isDefault: plan.isDefault || input.isDefault === true,
          familyId: plan.familyId,
          revision: plan.revision + 1,
        });
      } else {
        row = await this.repository.updatePlan(tx, id, input.version, flags);
        if (!row) throw AppError.staleVersion();
      }
      const before = presentPlan(plan, current.tenantCount);
      const after = presentPlan(row, current.tenantCount);
      await this.audit.record(tx, {
        orgId: null,
        actorUserId: auth.userId,
        action: termsChanged ? 'platform.plan_revised' : 'platform.plan_updated',
        entityType: 'subscription_plan',
        entityId: row.id,
        correlationId: auth.requestId ?? null,
        before: auditPlan(before),
        after: { ...auditPlan(after), revision: after.revision },
      });
      return after;
    });
  }
}
