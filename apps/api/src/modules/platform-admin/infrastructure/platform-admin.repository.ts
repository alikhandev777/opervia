import { Injectable } from '@nestjs/common';
import {
  branches,
  parties,
  productImages,
  organizationBranding,
  tenantDailyUsage,
  organizationMemberships,
  organizations,
  permissions,
  platformAdmins,
  roles,
  subscriptionPlans,
  tenantAccounts,
  tenantApplications,
  userRoleAssignments,
  users,
  PLAN_MODULES,
  type Database,
  type TransactionContext,
} from '@erp/db';
import type { UsagePricingRates } from '@erp/domain';
import { and, asc, count, desc, eq, gt, ilike, isNotNull, isNull, ne, or, sql } from 'drizzle-orm';
import { likePattern, offsetOf, type PageRequest } from '../../../core/http/pagination.ts';

type Db = Database | TransactionContext;

/**
 * Platform-admin SQL. Owns plans, tenant accounts, applications and platform admins. Reads
 * organizations, memberships, branches and roles read-only for tenant listings and usage counts
 * (documented cross-module read, docs/DECISIONS.md); organization status is written through the
 * organization module.
 */
@Injectable()
export class PlatformAdminRepository {
  // --- Platform admins / entitlements ------------------------------------------------------
  async isPlatformAdmin(db: Db, userId: string): Promise<boolean> {
    const [row] = await db
      .select({ userId: platformAdmins.userId })
      .from(platformAdmins)
      .where(eq(platformAdmins.userId, userId));
    return Boolean(row);
  }

  async grantPlatformAdmin(tx: TransactionContext, userId: string): Promise<boolean> {
    const rows = await tx
      .insert(platformAdmins)
      .values({ userId })
      .onConflictDoNothing()
      .returning();
    return rows.length > 0;
  }

  /** Permission codes of optional modules that the tenant's plan does not include. */
  async disabledPermissionCodes(db: Db, orgId: string): Promise<string[]> {
    const gated = sql.raw(`array[${PLAN_MODULES.map((m) => `'${m}'`).join(', ')}]::text[]`);
    const rows = await db
      .select({ code: permissions.code })
      .from(permissions)
      .innerJoin(tenantAccounts, eq(tenantAccounts.orgId, orgId))
      .innerJoin(subscriptionPlans, eq(subscriptionPlans.id, tenantAccounts.planId))
      .where(
        and(
          sql`${permissions.module} = any(${gated})`,
          sql`not (${permissions.module} = any(${subscriptionPlans.modules}))`,
        ),
      );
    return rows.map((r) => r.code);
  }

  /** Locks the tenant account (serializes capacity checks per tenant) and returns its limits. */
  async lockAccountWithPlan(tx: TransactionContext, orgId: string) {
    const [row] = await tx
      .select({ account: tenantAccounts, plan: subscriptionPlans })
      .from(tenantAccounts)
      .innerJoin(subscriptionPlans, eq(subscriptionPlans.id, tenantAccounts.planId))
      .where(eq(tenantAccounts.orgId, orgId))
      .for('update', { of: tenantAccounts });
    return row ?? null;
  }

  async activeUserCount(db: Db, orgId: string): Promise<number> {
    const [row] = await db
      .select({ n: count() })
      .from(organizationMemberships)
      .where(
        and(eq(organizationMemberships.orgId, orgId), eq(organizationMemberships.status, 'ACTIVE')),
      );
    return Number(row?.n ?? 0);
  }

  async activeBranchCount(db: Db, orgId: string): Promise<number> {
    const [row] = await db
      .select({ n: count() })
      .from(branches)
      .where(and(eq(branches.orgId, orgId), eq(branches.status, 'ACTIVE')));
    return Number(row?.n ?? 0);
  }

  async publicPlans(db: Db) {
    return (
      db
        .select({
          id: subscriptionPlans.id,
          code: subscriptionPlans.code,
          name: subscriptionPlans.name,
          version: subscriptionPlans.version,
          description: subscriptionPlans.description,
          maxUsers: subscriptionPlans.maxUsers,
          maxBranches: subscriptionPlans.maxBranches,
          modules: subscriptionPlans.modules,
          monthlyPrice: subscriptionPlans.monthlyPrice,
          normalPrice: subscriptionPlans.normalPrice,
          billingInterval: subscriptionPlans.billingInterval,
          isPublic: subscriptionPlans.isPublic,
          maxParties: subscriptionPlans.maxParties,
          maxDailyTransactions: subscriptionPlans.maxDailyTransactions,
          maxStorageMb: subscriptionPlans.maxStorageMb,
          currency: subscriptionPlans.currency,
          trialDays: subscriptionPlans.trialDays,
          paymentInstructions: subscriptionPlans.paymentInstructions,
          pricingModel: subscriptionPlans.pricingModel,
          usagePricing: subscriptionPlans.usagePricing,
        })
        .from(subscriptionPlans)
        .where(
          and(
            eq(subscriptionPlans.status, 'ACTIVE'),
            eq(subscriptionPlans.isPublic, true),
            isNull(subscriptionPlans.parentPlanId),
            isNull(subscriptionPlans.supersededAt),
            or(
              isNotNull(subscriptionPlans.trialDays),
              and(
                eq(subscriptionPlans.pricingModel, 'USAGE'),
                isNotNull(subscriptionPlans.paymentInstructions),
                sql`length(btrim(${subscriptionPlans.paymentInstructions})) > 0`,
              ),
              eq(subscriptionPlans.monthlyPrice, '0'),
              and(
                gt(subscriptionPlans.monthlyPrice, '0'),
                isNotNull(subscriptionPlans.paymentInstructions),
                sql`length(btrim(${subscriptionPlans.paymentInstructions})) > 0`,
              ),
            ),
          ),
        )
        // Free and trial-only plans (no price) first, then ascending price. Postgres sorts NULLs
        // last, so a missing price is treated as 0.
        .orderBy(
          asc(sql`coalesce(${subscriptionPlans.monthlyPrice}, 0)`),
          asc(subscriptionPlans.code),
        )
    );
  }

  async tenantAccessActive(db: Db, orgId: string): Promise<boolean> {
    const [row] = await db
      .select({ orgId: tenantAccounts.orgId })
      .from(tenantAccounts)
      .where(
        and(
          eq(tenantAccounts.orgId, orgId),
          isNull(tenantAccounts.suspendedAt),
          or(isNull(tenantAccounts.trialEndsAt), gt(tenantAccounts.trialEndsAt, new Date())),
        ),
      );
    return Boolean(row);
  }

  async userExists(db: Db, email: string): Promise<boolean> {
    const [row] = await db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.emailNormalized, email));
    return Boolean(row);
  }

  async applicationProof(db: Db, id: string) {
    const [row] = await db
      .select({ mime: tenantApplications.proofMime, base64: tenantApplications.proofBase64 })
      .from(tenantApplications)
      .where(eq(tenantApplications.id, id));
    return row?.mime && row.base64 ? { mime: row.mime, base64: row.base64 } : null;
  }

  /** Read retained resources; archived parties still count, the system walk-in does not. */
  async resourceUsage(db: Db, orgId: string) {
    const [partyCount] = await db
      .select({ n: count() })
      .from(parties)
      .where(and(eq(parties.orgId, orgId), eq(parties.isWalkIn, false)));
    const [images] = await db
      .select({ bytes: sql<string>`coalesce(sum(${productImages.byteSize}), 0)` })
      .from(productImages)
      .where(eq(productImages.orgId, orgId));
    const [branding] = await db
      .select({
        bytes: sql<number>`coalesce(octet_length(decode(${organizationBranding.logoPng}, 'base64')), 0)`,
      })
      .from(organizationBranding)
      .where(eq(organizationBranding.orgId, orgId));
    return {
      parties: Number(partyCount?.n ?? 0),
      storageBytes: Number(images?.bytes ?? 0) + Number(branding?.bytes ?? 0),
    };
  }

  async consumeDailyOperation(tx: TransactionContext, orgId: string, limit: number | null) {
    const [org] = await tx
      .select({
        day: sql<string>`(statement_timestamp() at time zone ${organizations.timezone})::date::text`,
      })
      .from(organizations)
      .where(eq(organizations.id, orgId));
    if (!org) return false;
    const [row] = await tx
      .insert(tenantDailyUsage)
      .values({ orgId, businessDate: org.day, operations: 1 })
      .onConflictDoUpdate({
        target: [tenantDailyUsage.orgId, tenantDailyUsage.businessDate],
        set: { operations: sql`${tenantDailyUsage.operations} + 1` },
      })
      .returning();
    return limit === null || (row?.operations ?? 0) <= limit;
  }

  async dailyOperations(db: Db, orgId: string) {
    const [row] = await db
      .select({ operations: tenantDailyUsage.operations })
      .from(tenantDailyUsage)
      .innerJoin(organizations, eq(organizations.id, tenantDailyUsage.orgId))
      .where(
        and(
          eq(tenantDailyUsage.orgId, orgId),
          sql`${tenantDailyUsage.businessDate} = (statement_timestamp() at time zone ${organizations.timezone})::date`,
        ),
      );
    return row?.operations ?? 0;
  }

  // --- Plans -------------------------------------------------------------------------------
  private planColumns() {
    return {
      plan: subscriptionPlans,
      // Tenants on any revision of this plan; older revisions keep their own terms.
      tenantCount: sql<number>`(select count(*)::int from ${tenantAccounts} ta join subscription_plans fp on fp.id = ta.plan_id where fp.family_id = ${subscriptionPlans.familyId})`,
    };
  }

  async listPlans(db: Db, status: 'ACTIVE' | 'INACTIVE' | undefined, page: PageRequest) {
    // Per-customer snapshots of usage plans are internal and never listed.
    const where = status
      ? and(
          eq(subscriptionPlans.status, status),
          isNull(subscriptionPlans.parentPlanId),
          isNull(subscriptionPlans.supersededAt),
        )
      : and(isNull(subscriptionPlans.parentPlanId), isNull(subscriptionPlans.supersededAt));
    const rows = await db
      .select(this.planColumns())
      .from(subscriptionPlans)
      .where(where)
      .orderBy(asc(subscriptionPlans.code))
      .limit(page.pageSize)
      .offset(offsetOf(page));
    const [total] = await db.select({ n: count() }).from(subscriptionPlans).where(where);
    return { rows, total: Number(total?.n ?? 0) };
  }

  async getPlan(db: Db, id: string, lock = false) {
    const query = db
      .select(this.planColumns())
      .from(subscriptionPlans)
      .where(eq(subscriptionPlans.id, id));
    const [row] = lock ? await query.for('update', { of: subscriptionPlans }) : await query;
    return row ?? null;
  }

  async insertPlan(
    tx: TransactionContext,
    input: {
      code: string;
      name: string;
      normalPrice?: string | null;
      billingInterval?: string;
      isPublic?: boolean;
      maxParties?: number | null;
      maxDailyTransactions?: number | null;
      maxStorageMb?: number | null;
      monthlyPrice?: string | null;
      currency?: string;
      trialDays?: number | null;
      paymentInstructions?: string | null;
      description: string | null;
      maxUsers: number | null;
      maxBranches: number | null;
      modules: string[];
      pricingModel?: 'FIXED' | 'USAGE';
      usagePricing?: UsagePricingRates | null;
      parentPlanId?: string | null;
      status?: 'ACTIVE' | 'INACTIVE';
      isDefault?: boolean;
      familyId?: string;
      revision?: number;
    },
  ) {
    const [row] = await tx.insert(subscriptionPlans).values(input).returning();
    return row!;
  }

  /** Retire a revision: it stays readable for tenants on it but is never listed or default. */
  async supersedePlan(tx: TransactionContext, id: string, version: number) {
    const [row] = await tx
      .update(subscriptionPlans)
      .set({
        supersededAt: new Date(),
        isDefault: false,
        isPublic: false,
        updatedAt: new Date(),
        version: sql`${subscriptionPlans.version} + 1`,
      })
      .where(and(eq(subscriptionPlans.id, id), eq(subscriptionPlans.version, version)))
      .returning();
    return row ?? null;
  }

  async updatePlan(
    tx: TransactionContext,
    id: string,
    version: number,
    changes: Partial<{
      name: string;
      normalPrice: string | null;
      billingInterval: string;
      isPublic: boolean;
      maxParties: number | null;
      maxDailyTransactions: number | null;
      maxStorageMb: number | null;
      monthlyPrice: string | null;
      currency: string;
      trialDays: number | null;
      paymentInstructions: string | null;
      description: string | null;
      maxUsers: number | null;
      maxBranches: number | null;
      modules: string[];
      status: 'ACTIVE' | 'INACTIVE';
      isDefault: boolean;
      usagePricing: UsagePricingRates;
    }>,
  ) {
    const [row] = await tx
      .update(subscriptionPlans)
      .set({
        ...changes,
        updatedAt: new Date(),
        version: sql`${subscriptionPlans.version} + 1`,
      })
      .where(and(eq(subscriptionPlans.id, id), eq(subscriptionPlans.version, version)))
      .returning();
    return row ?? null;
  }

  async clearDefaultPlan(tx: TransactionContext, exceptId: string) {
    await tx
      .update(subscriptionPlans)
      .set({
        isDefault: false,
        updatedAt: new Date(),
        version: sql`${subscriptionPlans.version} + 1`,
      })
      .where(and(eq(subscriptionPlans.isDefault, true), ne(subscriptionPlans.id, exceptId)));
  }

  /** Serializes a limit change with concurrent capacity checks of the plan's tenants. */
  async lockAccountsOnPlan(tx: TransactionContext, planId: string) {
    await tx
      .select({ orgId: tenantAccounts.orgId })
      .from(tenantAccounts)
      .where(eq(tenantAccounts.planId, planId))
      .for('update');
  }

  /** Highest active user and branch counts among tenants on the plan (limit-lowering check). */
  async planPeakUsage(db: Db, planId: string) {
    const [row] = await db
      .select({
        users: sql<number>`coalesce(max((select count(*) from ${organizationMemberships} m where m.org_id = ${tenantAccounts.orgId} and m.status = 'ACTIVE')), 0)::int`,
        branches: sql<number>`coalesce(max((select count(*) from ${branches} b where b.org_id = ${tenantAccounts.orgId} and b.status = 'ACTIVE')), 0)::int`,
      })
      .from(tenantAccounts)
      .where(eq(tenantAccounts.planId, planId));
    const accounts = await db
      .select({ orgId: tenantAccounts.orgId })
      .from(tenantAccounts)
      .where(eq(tenantAccounts.planId, planId));
    let parties = 0,
      storageBytes = 0;
    for (const account of accounts) {
      const usage = await this.resourceUsage(db, account.orgId);
      parties = Math.max(parties, usage.parties);
      storageBytes = Math.max(storageBytes, usage.storageBytes);
    }
    return {
      users: Number(row?.users ?? 0),
      branches: Number(row?.branches ?? 0),
      parties,
      storageBytes,
    };
  }

  // --- Tenants -----------------------------------------------------------------------------
  private tenantColumns() {
    return {
      org: organizations,
      account: tenantAccounts,
      plan: {
        id: subscriptionPlans.id,
        code: subscriptionPlans.code,
        name: subscriptionPlans.name,
      },
      activeUsers: sql<number>`(select count(*)::int from ${organizationMemberships} m where m.org_id = ${organizations.id} and m.status = 'ACTIVE')`,
      activeBranches: sql<number>`(select count(*)::int from ${branches} b where b.org_id = ${organizations.id} and b.status = 'ACTIVE')`,
    };
  }

  async listTenants(
    db: Db,
    filters: { status?: 'ACTIVE' | 'SUSPENDED'; q?: string },
    page: PageRequest,
  ) {
    const where = and(
      filters.status === 'ACTIVE' ? isNull(tenantAccounts.suspendedAt) : undefined,
      filters.status === 'SUSPENDED' ? isNotNull(tenantAccounts.suspendedAt) : undefined,
      filters.q
        ? or(
            ilike(organizations.code, likePattern(filters.q, 'contains')),
            ilike(organizations.name, likePattern(filters.q, 'contains')),
          )
        : undefined,
    );
    const rows = await db
      .select(this.tenantColumns())
      .from(organizations)
      .innerJoin(tenantAccounts, eq(tenantAccounts.orgId, organizations.id))
      .innerJoin(subscriptionPlans, eq(subscriptionPlans.id, tenantAccounts.planId))
      .where(where)
      .orderBy(asc(organizations.code))
      .limit(page.pageSize)
      .offset(offsetOf(page));
    const [total] = await db
      .select({ n: count() })
      .from(organizations)
      .innerJoin(tenantAccounts, eq(tenantAccounts.orgId, organizations.id))
      .where(where);
    return { rows, total: Number(total?.n ?? 0) };
  }

  async getTenant(db: Db, orgId: string) {
    const [row] = await db
      .select(this.tenantColumns())
      .from(organizations)
      .innerJoin(tenantAccounts, eq(tenantAccounts.orgId, organizations.id))
      .innerJoin(subscriptionPlans, eq(subscriptionPlans.id, tenantAccounts.planId))
      .where(eq(organizations.id, orgId));
    return row ?? null;
  }

  async lockAccount(tx: TransactionContext, orgId: string) {
    const [row] = await tx
      .select()
      .from(tenantAccounts)
      .where(eq(tenantAccounts.orgId, orgId))
      .for('update');
    return row ?? null;
  }

  async updateAccount(
    tx: TransactionContext,
    orgId: string,
    version: number,
    changes: Partial<{
      planId: string;
      trialEndsAt: Date | null;
      suspendedAt: Date | null;
      suspensionReason: string | null;
    }>,
  ) {
    const [row] = await tx
      .update(tenantAccounts)
      .set({ ...changes, updatedAt: new Date(), version: sql`${tenantAccounts.version} + 1` })
      .where(and(eq(tenantAccounts.orgId, orgId), eq(tenantAccounts.version, version)))
      .returning();
    return row ?? null;
  }

  /** Members with their organization-wide role names; owners first, then by name. */
  async tenantMembers(db: Db, orgId: string) {
    return db
      .select({
        userId: users.id,
        email: users.email,
        displayName: users.displayName,
        membershipStatus: organizationMemberships.status,
        roles: sql<
          string[]
        >`coalesce(array_agg(distinct ${roles.name}) filter (where ${roles.name} is not null), '{}')`,
        isOwner: sql<boolean>`coalesce(bool_or(${roles.code} = 'owner'), false)`,
      })
      .from(organizationMemberships)
      .innerJoin(users, eq(users.id, organizationMemberships.userId))
      .leftJoin(
        userRoleAssignments,
        and(
          eq(userRoleAssignments.orgId, organizationMemberships.orgId),
          eq(userRoleAssignments.userId, organizationMemberships.userId),
        ),
      )
      .leftJoin(
        roles,
        and(eq(roles.orgId, userRoleAssignments.orgId), eq(roles.id, userRoleAssignments.roleId)),
      )
      .where(eq(organizationMemberships.orgId, orgId))
      .groupBy(users.id, users.email, users.displayName, organizationMemberships.status)
      .orderBy(desc(sql`coalesce(bool_or(${roles.code} = 'owner'), false)`), asc(users.displayName))
      .limit(200);
  }

  /** An ACTIVE member with an ACTIVE account, or the first such owner when userId is null. */
  async impersonationTarget(db: Db, orgId: string, userId: string | null) {
    const [row] = await db
      .select({ userId: users.id })
      .from(organizationMemberships)
      .innerJoin(users, eq(users.id, organizationMemberships.userId))
      .leftJoin(
        userRoleAssignments,
        and(
          eq(userRoleAssignments.orgId, organizationMemberships.orgId),
          eq(userRoleAssignments.userId, organizationMemberships.userId),
        ),
      )
      .leftJoin(
        roles,
        and(eq(roles.orgId, userRoleAssignments.orgId), eq(roles.id, userRoleAssignments.roleId)),
      )
      .where(
        and(
          eq(organizationMemberships.orgId, orgId),
          eq(organizationMemberships.status, 'ACTIVE'),
          eq(users.status, 'ACTIVE'),
          userId ? eq(users.id, userId) : eq(roles.code, 'owner'),
        ),
      )
      .orderBy(asc(organizationMemberships.createdAt))
      .limit(1);
    return row?.userId ?? null;
  }

  // --- Applications ------------------------------------------------------------------------
  private applicationColumns() {
    return {
      application: tenantApplications,
      ownerAccountExists: sql<boolean>`exists (select 1 from ${users} u where u.email_normalized = ${tenantApplications.ownerEmailNormalized})`,
    };
  }

  async insertApplication(
    tx: TransactionContext,
    input: {
      orgCode: string;
      orgName: string;
      baseCurrency: string;
      timezone: string;
      ownerEmail: string;
      ownerEmailNormalized: string;
      ownerDisplayName: string;
      ownerPasswordHash: string;
      requestedPlanId: string;
      requestedPlanName: string;
      requestedPlanVersion: number;
      quotedPrice: string | null;
      quotedCurrency: string;
      proofMime: string | null;
      proofBase64: string | null;
      ipAddress: string;
    },
  ) {
    const [row] = await tx.insert(tenantApplications).values(input).returning();
    return row!;
  }

  async recentApplicationsFromIp(db: Db, ipAddress: string, since: Date): Promise<number> {
    const [row] = await db
      .select({ n: count() })
      .from(tenantApplications)
      .where(
        and(
          eq(tenantApplications.ipAddress, ipAddress),
          sql`${tenantApplications.createdAt} > ${since}`,
        ),
      );
    return Number(row?.n ?? 0);
  }

  async organizationCodeExists(db: Db, code: string): Promise<boolean> {
    const [row] = await db
      .select({ id: organizations.id })
      .from(organizations)
      .where(eq(organizations.code, code));
    return Boolean(row);
  }

  async listApplications(
    db: Db,
    status: 'PENDING' | 'APPROVED' | 'REJECTED' | undefined,
    page: PageRequest,
  ) {
    const where = status ? eq(tenantApplications.status, status) : undefined;
    const rows = await db
      .select(this.applicationColumns())
      .from(tenantApplications)
      .where(where)
      .orderBy(desc(tenantApplications.createdAt))
      .limit(page.pageSize)
      .offset(offsetOf(page));
    const [total] = await db.select({ n: count() }).from(tenantApplications).where(where);
    return { rows, total: Number(total?.n ?? 0) };
  }

  async lockApplication(tx: TransactionContext, id: string) {
    const [row] = await tx
      .select(this.applicationColumns())
      .from(tenantApplications)
      .where(eq(tenantApplications.id, id))
      .for('update', { of: tenantApplications });
    return row ?? null;
  }

  async decideApplication(
    tx: TransactionContext,
    id: string,
    version: number,
    decision: {
      status: 'APPROVED' | 'REJECTED';
      decidedByUserId: string | null;
      decisionReason: string | null;
      orgId: string | null;
    },
  ) {
    const [row] = await tx
      .update(tenantApplications)
      .set({
        ...decision,
        decidedAt: new Date(),
        ownerPasswordHash: null,
        version: sql`${tenantApplications.version} + 1`,
      })
      .where(
        and(
          eq(tenantApplications.id, id),
          eq(tenantApplications.version, version),
          eq(tenantApplications.status, 'PENDING'),
        ),
      )
      .returning();
    return row ?? null;
  }
}
