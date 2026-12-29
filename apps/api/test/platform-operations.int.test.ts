import { randomUUID } from 'node:crypto';
import type {
  ActiveAnnouncementList,
  Announcement,
  AnnouncementList,
  PlatformOverview,
  PlatformSettings,
  PlatformSystemHealth,
  TenantUsageList,
} from '@erp/contracts';
import { platformAdmins, subscriptionPlans, tenantAccounts, users } from '@erp/db';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hashPassword } from '../src/core/security/password.ts';
import {
  ApiSession,
  OWNER_PASSWORD,
  ownerSession,
  provisionTenant,
  type Tenant as TestTenant,
} from './helpers/session.ts';
import { matchesComponent, startTestApp, type TestApp } from './helpers/test-app.ts';

type Problem = { code: string };

let t: TestApp;
let tenant: TestTenant;
let admin: ApiSession;
const adminEmail = `ops-${randomUUID().slice(0, 8)}@test.local`;

beforeAll(async () => {
  t = await startTestApp();
  tenant = await provisionTenant(t.app, 'OPSA');
  const db = t.database!.db;
  const [user] = await db
    .insert(users)
    .values({
      email: adminEmail,
      emailNormalized: adminEmail,
      displayName: 'Operator',
      passwordHash: await hashPassword(OWNER_PASSWORD),
    })
    .returning();
  await db.insert(platformAdmins).values({ userId: user!.id });
  admin = new ApiSession(t.app);
  expect((await admin.login(adminEmail, OWNER_PASSWORD)).status).toBe(200);
});
afterAll(async () => {
  await t?.close();
});

describe('access control', () => {
  it('restricts operator endpoints to platform administrators', async () => {
    const owner = await ownerSession(t.app, tenant);
    for (const path of [
      '/platform/overview',
      '/platform/usage',
      '/platform/system-health',
      '/platform/announcements',
      '/platform/settings',
    ]) {
      const denied = await owner.get<Problem>(path);
      expect(denied.status, path).toBe(403);
      expect(denied.body.code).toBe('PLATFORM_ADMIN_REQUIRED');
      expect((await new ApiSession(t.app).get(path)).status, path).toBe(401);
    }
    const write = await owner.post<Problem>('/platform/announcements', {
      title: 'x',
      message: 'y',
      severity: 'INFO',
    });
    expect(write.body.code).toBe('PLATFORM_ADMIN_REQUIRED');
  });
});

describe('overview, usage and health', () => {
  it('reports platform totals', async () => {
    const res = await admin.get<PlatformOverview>('/platform/overview');
    expect(res.status).toBe(200);
    expect(matchesComponent('PlatformOverview', res.body).ok).toBe(true);
    expect(res.body.tenants.total).toBeGreaterThanOrEqual(1);
    expect(res.body.tenants.active + res.body.tenants.suspended).toBe(res.body.tenants.total);
    expect(res.body.byPlan.reduce((sum, p) => sum + p.tenants, 0)).toBe(res.body.tenants.total);
  });

  it('flags tenants that are near or over a plan limit', async () => {
    const db = t.database!.db;
    const [plan] = await db.select().from(subscriptionPlans).where(eq(subscriptionPlans.isDefault, true));
    await db
      .update(subscriptionPlans)
      .set({ maxUsers: 1, maxBranches: 5 })
      .where(eq(subscriptionPlans.id, plan!.id));
    const res = await admin.get<TenantUsageList>(`/platform/usage?q=${tenant.code}`);
    expect(res.status).toBe(200);
    expect(matchesComponent('TenantUsageList', res.body).ok).toBe(true);
    const row = res.body.items.find((item) => item.tenantId === tenant.orgId);
    expect(row?.users).toEqual({ used: 1, limit: 1 });
    expect(row?.branches.limit).toBe(5);
    // One of one user is exactly at the limit: near, not over.
    expect(row?.attention).toBe('NEAR_LIMIT');
    await db
      .update(subscriptionPlans)
      .set({ maxUsers: null, maxBranches: null })
      .where(eq(subscriptionPlans.id, plan!.id));
    const after = await admin.get<TenantUsageList>(`/platform/usage?q=${tenant.code}`);
    expect(after.body.items.find((i) => i.tenantId === tenant.orgId)?.attention).toBe('OK');
  });

  it('marks a suspended tenant in the usage list and excludes it from active totals', async () => {
    const db = t.database!.db;
    const before = (await admin.get<PlatformOverview>('/platform/overview')).body;
    await db
      .update(tenantAccounts)
      .set({ suspendedAt: new Date(), suspensionReason: 'Test suspension' })
      .where(eq(tenantAccounts.orgId, tenant.orgId));
    const after = (await admin.get<PlatformOverview>('/platform/overview')).body;
    expect(after.tenants.suspended).toBe(before.tenants.suspended + 1);
    const usage = await admin.get<TenantUsageList>(`/platform/usage?q=${tenant.code}`);
    expect(usage.body.items.find((i) => i.tenantId === tenant.orgId)?.status).toBe('SUSPENDED');
    await db
      .update(tenantAccounts)
      .set({ suspendedAt: null, suspensionReason: null })
      .where(eq(tenantAccounts.orgId, tenant.orgId));
  });

  it('reports a healthy system', async () => {
    const res = await admin.get<PlatformSystemHealth>('/platform/system-health');
    expect(res.status).toBe(200);
    expect(matchesComponent('PlatformSystemHealth', res.body).ok).toBe(true);
    expect(res.body.status).toBe('ok');
    expect(res.body.database.status).toBe('up');
    expect(res.body.database.appliedMigrations).toBeGreaterThan(0);
  });
});

describe('announcements', () => {
  it('publishes, schedules, ends and deactivates banners shown to tenant users', async () => {
    const owner = await ownerSession(t.app, tenant);
    expect((await owner.get<ActiveAnnouncementList>('/announcements/active')).body.items).toEqual([]);

    const bad = await admin.post<Problem>('/platform/announcements', {
      title: 'Bad',
      message: 'Window',
      severity: 'INFO',
      startsAt: '2030-01-02T00:00:00.000Z',
      endsAt: '2030-01-01T00:00:00.000Z',
    });
    expect(bad.status).toBe(422);
    expect(bad.body.code).toBe('INVALID_WINDOW');

    const live = await admin.post<Announcement>('/platform/announcements', {
      title: 'Maintenance',
      message: 'Planned downtime tonight.',
      severity: 'WARNING',
    });
    expect(live.status).toBe(201);
    expect(matchesComponent('Announcement', live.body).ok).toBe(true);
    expect(live.body.status).toBe('LIVE');
    const scheduled = await admin.post<Announcement>('/platform/announcements', {
      title: 'Later',
      message: 'Not yet.',
      severity: 'INFO',
      startsAt: '2099-01-01T00:00:00.000Z',
    });
    expect(scheduled.body.status).toBe('SCHEDULED');

    const visible = await owner.get<ActiveAnnouncementList>('/announcements/active');
    expect(visible.body.items.map((i) => i.title)).toEqual(['Maintenance']);
    expect(matchesComponent('ActiveAnnouncementList', visible.body).ok).toBe(true);

    const stale = await admin.patch<Problem>(`/platform/announcements/${live.body.id}`, {
      active: false,
      version: 99,
    });
    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe('STALE_VERSION');

    const off = await admin.patch<Announcement>(`/platform/announcements/${live.body.id}`, {
      active: false,
      version: live.body.version,
    });
    expect(off.status).toBe(200);
    expect(off.body.status).toBe('INACTIVE');
    expect(off.body.version).toBe(live.body.version + 1);
    expect((await owner.get<ActiveAnnouncementList>('/announcements/active')).body.items).toEqual([]);

    const list = await admin.get<AnnouncementList>('/platform/announcements');
    expect(list.body.total).toBe(2);
    expect(matchesComponent('AnnouncementList', list.body).ok).toBe(true);
  });
});

describe('platform settings', () => {
  it('closes and reopens public sign-up', async () => {
    const current = await admin.get<PlatformSettings>('/platform/settings');
    expect(current.status).toBe(200);
    expect(matchesComponent('PlatformSettings', current.body).ok).toBe(true);
    expect(current.body.signupsEnabled).toBe(true);

    const invalid = await admin.put<Problem>('/platform/settings', {
      signupsEnabled: false,
      supportEmail: 'not-an-email',
      version: current.body.version,
    });
    expect(invalid.status).toBe(422);
    expect(invalid.body.code).toBe('INVALID_SUPPORT_EMAIL');

    const closed = await admin.put<PlatformSettings>('/platform/settings', {
      signupsEnabled: false,
      supportEmail: 'help@example.com',
      version: current.body.version,
    });
    expect(closed.status).toBe(200);
    expect(closed.body.version).toBe(current.body.version + 1);

    const stale = await admin.put<Problem>('/platform/settings', {
      signupsEnabled: true,
      supportEmail: null,
      version: current.body.version,
    });
    expect(stale.status).toBe(409);

    const signup = await new ApiSession(t.app).post<Problem & { detail?: string }>(
      '/tenant-applications',
      {
        organizationCode: 'CLOSED1',
        organizationName: 'Closed Co',
        baseCurrency: 'PKR',
        timezone: 'Asia/Karachi',
        ownerEmail: 'closed@test.local',
        ownerDisplayName: 'Owner',
        ownerPassword: OWNER_PASSWORD,
        planId: randomUUID(),
        planVersion: 1,
      },
    );
    expect(signup.status).toBe(403);
    expect(signup.body.code).toBe('SIGNUPS_DISABLED');
    expect(signup.body.detail).toContain('help@example.com');

    const reopened = await admin.put<PlatformSettings>('/platform/settings', {
      signupsEnabled: true,
      supportEmail: null,
      version: closed.body.version,
    });
    expect(reopened.body.signupsEnabled).toBe(true);
    expect(reopened.body.supportEmail).toBeNull();
  });
});
