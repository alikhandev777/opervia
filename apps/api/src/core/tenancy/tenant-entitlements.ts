import type { Database, TransactionContext } from '@erp/db';

/** Resources a subscription plan can limit. */
export type PlanLimitedResource = 'users' | 'branches';

/**
 * Port implemented by the platform-admin module (core never imports feature modules). It lets the
 * session layer apply platform access and plan entitlements, and lets feature modules enforce
 * plan limits inside their own transactions.
 */
export interface TenantEntitlements {
  /** Observes a business audit entry inside its transaction; implementation owns quota policy. */
  recordMutation(
    tx: TransactionContext,
    entry: { orgId: string | null; actorUserId: string | null; action: string },
  ): Promise<void>;
  /** Whether this tenant is currently permitted to use its workspace. */
  tenantAccessActive(db: Database | TransactionContext, orgId: string): Promise<boolean>;
  /** True when the user is a platform administrator. */
  isPlatformAdmin(db: Database | TransactionContext, userId: string): Promise<boolean>;
  /** Permission codes that the organization's plan does not include (removed from sessions). */
  disabledPermissions(
    db: Database | TransactionContext,
    orgId: string,
  ): Promise<ReadonlySet<string>>;
  /**
   * Locks the tenant's account row and throws 422 PLAN_LIMIT_REACHED when one more active
   * resource would exceed the plan. Call it inside the transaction that adds or reactivates it.
   */
  assertCapacity(
    tx: TransactionContext,
    orgId: string,
    resource: PlanLimitedResource,
  ): Promise<void>;
}

export const TENANT_ENTITLEMENTS = Symbol('TENANT_ENTITLEMENTS');
