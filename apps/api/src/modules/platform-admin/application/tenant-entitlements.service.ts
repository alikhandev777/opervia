import { Global, Injectable, Module } from '@nestjs/common';
import type { Database, TransactionContext } from '@erp/db';
import { AppError } from '../../../core/errors/app-error.ts';
import {
  type PlanLimitedResource,
  TENANT_ENTITLEMENTS,
  type TenantEntitlements,
} from '../../../core/tenancy/tenant-entitlements.ts';
import { PlatformAdminRepository } from '../infrastructure/platform-admin.repository.ts';

/** Implements the core entitlement port from platform data (plans, tenant accounts, admins). */
@Injectable()
export class TenantEntitlementsService implements TenantEntitlements {
  private readonly metered = new WeakMap<TransactionContext, Set<string>>();
  constructor(private readonly repository: PlatformAdminRepository) {}

  async recordMutation(
    tx: TransactionContext,
    entry: { orgId: string | null; actorUserId: string | null; action: string },
  ): Promise<void> {
    // Authentication, support, read/export audit and system provisioning do not spend an allowance.
    if (
      !entry.orgId ||
      !entry.actorUserId ||
      /^(auth|platform)\./.test(entry.action) ||
      /(?:exported|downloaded|viewed)$/.test(entry.action)
    )
      return;
    const row = await this.repository.lockAccountWithPlan(tx, entry.orgId);
    if (!row)
      throw new AppError(403, 'TENANT_UNAVAILABLE', 'Workspace subscription is unavailable');
    if (
      row.account.suspendedAt ||
      (row.account.trialEndsAt && row.account.trialEndsAt <= new Date())
    ) {
      throw new AppError(403, 'TENANT_UNAVAILABLE', 'Workspace access has expired or is suspended');
    }
    const { plan } = row;
    if (plan.maxParties !== null || plan.maxStorageMb !== null) {
      const usage = await this.repository.resourceUsage(tx, entry.orgId);
      if (plan.maxParties !== null && usage.parties > plan.maxParties) {
        throw AppError.unprocessable(
          'PLAN_LIMIT_REACHED',
          `The ${plan.name} plan allows ${plan.maxParties} total parties.`,
        );
      }
      if (plan.maxStorageMb !== null && usage.storageBytes > plan.maxStorageMb * 1048576) {
        throw AppError.unprocessable(
          'PLAN_LIMIT_REACHED',
          `The ${plan.name} plan allows ${plan.maxStorageMb} MB of storage.`,
        );
      }
    }
    let counted = this.metered.get(tx);
    if (!counted) {
      counted = new Set();
      this.metered.set(tx, counted);
    }
    if (!counted.has(entry.orgId)) {
      if (
        !(await this.repository.consumeDailyOperation(tx, entry.orgId, plan.maxDailyTransactions))
      ) {
        throw AppError.unprocessable(
          'PLAN_LIMIT_REACHED',
          `The ${plan.name} plan allows ${plan.maxDailyTransactions} transactions per day. The allowance resets at local midnight.`,
        );
      }
      counted.add(entry.orgId);
    }
  }

  tenantAccessActive(db: Database | TransactionContext, orgId: string): Promise<boolean> {
    return this.repository.tenantAccessActive(db, orgId);
  }

  isPlatformAdmin(db: Database | TransactionContext, userId: string): Promise<boolean> {
    return this.repository.isPlatformAdmin(db, userId);
  }

  async disabledPermissions(
    db: Database | TransactionContext,
    orgId: string,
  ): Promise<ReadonlySet<string>> {
    return new Set(await this.repository.disabledPermissionCodes(db, orgId));
  }

  async assertCapacity(
    tx: TransactionContext,
    orgId: string,
    resource: PlanLimitedResource,
  ): Promise<void> {
    const row = await this.repository.lockAccountWithPlan(tx, orgId);
    if (!row) return;
    const limit = resource === 'users' ? row.plan.maxUsers : row.plan.maxBranches;
    if (limit === null) return;
    const used =
      resource === 'users'
        ? await this.repository.activeUserCount(tx, orgId)
        : await this.repository.activeBranchCount(tx, orgId);
    if (used >= limit) {
      throw AppError.unprocessable(
        'PLAN_LIMIT_REACHED',
        `The ${row.plan.name} plan allows ${limit} active ${resource === 'users' ? 'users' : 'branches'}. Deactivate one or ask the platform administrator to change the plan.`,
      );
    }
  }
}

/**
 * Global so the session layer and feature modules resolve TENANT_ENTITLEMENTS without importing
 * the platform-admin module (which itself imports auth, organization and users).
 */
@Global()
@Module({
  providers: [
    PlatformAdminRepository,
    TenantEntitlementsService,
    { provide: TENANT_ENTITLEMENTS, useExisting: TenantEntitlementsService },
  ],
  exports: [TENANT_ENTITLEMENTS, PlatformAdminRepository],
})
export class TenantEntitlementsModule {}
