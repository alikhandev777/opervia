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
  constructor(private readonly repository: PlatformAdminRepository) {}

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
