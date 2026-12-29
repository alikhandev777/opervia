import { Inject, Injectable } from '@nestjs/common';
import {
  branches,
  countAppliedMigrations,
  organizationMemberships,
  organizations,
  outboxEvents,
  platformAnnouncements,
  platformSettings,
  subscriptionPlans,
  tenantAccounts,
  tenantApplications,
  type Database,
  type DatabaseHandle,
  type TransactionContext,
} from '@erp/db';
import { and, asc, count, desc, eq, gt, ilike, isNull, lte, or, sql } from 'drizzle-orm';
import { DATABASE } from '../../../core/db/database.module.ts';
import { likePattern, offsetOf, type PageRequest } from '../../../core/http/pagination.ts';

type Db = Database | TransactionContext;

/**
 * SQL for the operator dashboard, usage report, health probe, announcements and settings.
 * Reads organizations, memberships and branches read-only (documented cross-module read).
 */
@Injectable()
export class PlatformOperationsRepository {
  constructor(@Inject(DATABASE) private readonly database: DatabaseHandle) {}

  // --- Overview ----------------------------------------------------------------------------
  async overview(db: Db) {
    const [tenants] = await db
      .select({
        total: count(),
        suspended: sql<number>`count(*) filter (where ${tenantAccounts.suspendedAt} is not null)::int`,
        newLast30: sql<number>`count(*) filter (where ${organizations.createdAt} > now() - interval '30 days')::int`,
        trialsEndingSoon: sql<number>`count(*) filter (where ${tenantAccounts.suspendedAt} is null and ${tenantAccounts.trialEndsAt} > now() and ${tenantAccounts.trialEndsAt} <= now() + interval '7 days')::int`,
      })
      .from(tenantAccounts)
      .innerJoin(organizations, eq(organizations.id, tenantAccounts.orgId));
    const [pending] = await db
      .select({ n: count() })
      .from(tenantApplications)
      .where(eq(tenantApplications.status, 'PENDING'));
    const [users] = await db
      .select({ n: sql<number>`count(distinct ${organizationMemberships.userId})::int` })
      .from(organizationMemberships)
      .innerJoin(tenantAccounts, eq(tenantAccounts.orgId, organizationMemberships.orgId))
      .where(and(eq(organizationMemberships.status, 'ACTIVE'), isNull(tenantAccounts.suspendedAt)));
    const [activeBranches] = await db
      .select({ n: count() })
      .from(branches)
      .innerJoin(tenantAccounts, eq(tenantAccounts.orgId, branches.orgId))
      .where(and(eq(branches.status, 'ACTIVE'), isNull(tenantAccounts.suspendedAt)));
    const byPlan = await db
      .select({
        planId: subscriptionPlans.id,
        code: subscriptionPlans.code,
        name: subscriptionPlans.name,
        tenants: count(tenantAccounts.orgId),
      })
      .from(subscriptionPlans)
      .innerJoin(tenantAccounts, eq(tenantAccounts.planId, subscriptionPlans.id))
      .groupBy(subscriptionPlans.id, subscriptionPlans.code, subscriptionPlans.name)
      .orderBy(desc(count(tenantAccounts.orgId)), asc(subscriptionPlans.code));
    return {
      total: Number(tenants?.total ?? 0),
      suspended: Number(tenants?.suspended ?? 0),
      newLast30: Number(tenants?.newLast30 ?? 0),
      trialsEndingSoon: Number(tenants?.trialsEndingSoon ?? 0),
      pendingApplications: Number(pending?.n ?? 0),
      activeUsers: Number(users?.n ?? 0),
      activeBranches: Number(activeBranches?.n ?? 0),
      byPlan: byPlan.map((row) => ({ ...row, tenants: Number(row.tenants) })),
    };
  }

  // --- Usage -------------------------------------------------------------------------------
  async listUsage(db: Db, q: string | undefined, page: PageRequest) {
    const where = q
      ? or(
          ilike(organizations.code, likePattern(q, 'contains')),
          ilike(organizations.name, likePattern(q, 'contains')),
        )
      : undefined;
    const rows = await db
      .select({
        orgId: organizations.id,
        code: organizations.code,
        name: organizations.name,
        suspendedAt: tenantAccounts.suspendedAt,
        plan: {
          id: subscriptionPlans.id,
          code: subscriptionPlans.code,
          name: subscriptionPlans.name,
        },
        maxUsers: subscriptionPlans.maxUsers,
        maxBranches: subscriptionPlans.maxBranches,
        maxParties: subscriptionPlans.maxParties,
        maxStorageMb: subscriptionPlans.maxStorageMb,
        maxDailyTransactions: subscriptionPlans.maxDailyTransactions,
        activeUsers: sql<number>`(select count(*)::int from ${organizationMemberships} m where m.org_id = ${organizations.id} and m.status = 'ACTIVE')`,
        activeBranches: sql<number>`(select count(*)::int from ${branches} b where b.org_id = ${organizations.id} and b.status = 'ACTIVE')`,
      })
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

  // --- Health ------------------------------------------------------------------------------
  /** Never throws: an unreachable database is reported, not propagated. */
  async probe() {
    const started = performance.now();
    try {
      const db = this.database.db;
      const size = await db.execute<{ bytes: string }>(
        sql`select pg_database_size(current_database())::text as bytes`,
      );
      const latencyMs = Math.round(performance.now() - started);
      const appliedMigrations = await countAppliedMigrations(db);
      const [outbox] = await db
        .select({ pending: count(), oldest: sql<Date | null>`min(${outboxEvents.createdAt})` })
        .from(outboxEvents)
        .where(isNull(outboxEvents.publishedAt));
      return {
        up: true as const,
        latencyMs,
        appliedMigrations,
        sizeBytes: size.rows[0] ? Number(size.rows[0].bytes) : null,
        outboxPending: Number(outbox?.pending ?? 0),
        outboxOldest: outbox?.oldest ? new Date(outbox.oldest) : null,
      };
    } catch {
      return { up: false as const };
    }
  }

  // --- Announcements -----------------------------------------------------------------------
  async listAnnouncements(db: Db, page: PageRequest) {
    const rows = await db
      .select()
      .from(platformAnnouncements)
      .orderBy(desc(platformAnnouncements.createdAt), desc(platformAnnouncements.id))
      .limit(page.pageSize)
      .offset(offsetOf(page));
    const [total] = await db.select({ n: count() }).from(platformAnnouncements);
    return { rows, total: Number(total?.n ?? 0) };
  }

  async getAnnouncement(tx: TransactionContext, id: string, lock = false) {
    const query = tx.select().from(platformAnnouncements).where(eq(platformAnnouncements.id, id));
    const [row] = await (lock ? query.for('update') : query);
    return row ?? null;
  }

  async insertAnnouncement(
    tx: TransactionContext,
    values: {
      title: string;
      message: string;
      severity: string;
      startsAt: Date | null;
      endsAt: Date | null;
      createdByUserId: string;
    },
  ) {
    const [row] = await tx
      .insert(platformAnnouncements)
      .values({
        title: values.title,
        message: values.message,
        severity: values.severity,
        ...(values.startsAt ? { startsAt: values.startsAt } : {}),
        endsAt: values.endsAt,
        createdByUserId: values.createdByUserId,
      })
      .returning();
    if (!row) throw new Error('Announcement insert returned no row');
    return row;
  }

  async updateAnnouncement(
    tx: TransactionContext,
    id: string,
    patch: Partial<{
      title: string;
      message: string;
      severity: string;
      startsAt: Date;
      endsAt: Date | null;
      active: boolean;
    }>,
  ) {
    const [row] = await tx
      .update(platformAnnouncements)
      .set({
        ...patch,
        updatedAt: sql`now()`,
        version: sql`${platformAnnouncements.version} + 1`,
      })
      .where(eq(platformAnnouncements.id, id))
      .returning();
    if (!row) throw new Error('Announcement update returned no row');
    return row;
  }

  /** Live now: active, started, and not ended. Most severe first, then newest. */
  async liveAnnouncements(db: Db) {
    return db
      .select({
        id: platformAnnouncements.id,
        title: platformAnnouncements.title,
        message: platformAnnouncements.message,
        severity: platformAnnouncements.severity,
      })
      .from(platformAnnouncements)
      .where(
        and(
          eq(platformAnnouncements.active, true),
          lte(platformAnnouncements.startsAt, sql`now()`),
          or(isNull(platformAnnouncements.endsAt), gt(platformAnnouncements.endsAt, sql`now()`)),
        ),
      )
      .orderBy(
        sql`case ${platformAnnouncements.severity} when 'CRITICAL' then 0 when 'WARNING' then 1 else 2 end`,
        desc(platformAnnouncements.startsAt),
      )
      .limit(20);
  }

  // --- Settings ----------------------------------------------------------------------------
  async getSettings(db: Db) {
    const [row] = await db.select().from(platformSettings);
    return row ?? null;
  }

  async lockSettings(tx: TransactionContext) {
    const [row] = await tx.select().from(platformSettings).for('update');
    return row ?? null;
  }

  async updateSettings(
    tx: TransactionContext,
    values: { signupsEnabled: boolean; supportEmail: string | null; updatedByUserId: string },
  ) {
    const [row] = await tx
      .update(platformSettings)
      .set({
        signupsEnabled: values.signupsEnabled,
        supportEmail: values.supportEmail,
        updatedByUserId: values.updatedByUserId,
        updatedAt: sql`now()`,
        version: sql`${platformSettings.version} + 1`,
      })
      .returning();
    if (!row) throw new Error('Settings update returned no row');
    return row;
  }
}
