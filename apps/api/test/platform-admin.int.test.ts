import { randomUUID } from 'node:crypto';
import type {
  SessionInfo,
  SubscriptionPlan,
  SubscriptionPlanList,
  Tenant,
  TenantApplication,
  TenantApplicationList,
  TenantDetail,
  TenantList,
} from '@erp/contracts';
import {
  auditEvents,
  platformAdmins,
  sessions,
  tenantAccounts,
  tenantApplications,
  users,
  tenantDailyUsage,
  parties,
} from '@erp/db';
import { PNG } from 'pngjs';
import { and, eq } from 'drizzle-orm';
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

type Problem = { code: string; detail?: string };

let t: TestApp;
let tenant: TestTenant;
let other: TestTenant;
let admin: ApiSession;
const adminEmail = `platform-${randomUUID().slice(0, 8)}@test.local`;

async function login(email: string, password = OWNER_PASSWORD) {
  const session = new ApiSession(t.app);
  const res = await session.login(email, password);
  expect(res.status).toBe(200);
  return { session, info: res.body as unknown as SessionInfo };
}

async function tenantRecord(orgId: string): Promise<Tenant> {
  const res = await admin.get<TenantDetail>(`/platform/tenants/${orgId}`);
  expect(res.status).toBe(200);
  return res.body.tenant;
}

async function standardPlan(): Promise<SubscriptionPlan> {
  const res = await admin.get<SubscriptionPlanList>('/platform/plans');
  const plan = res.body.items.find((p) => p.isDefault);
  expect(plan?.code).toBe('STANDARD');
  return plan!;
}

beforeAll(async () => {
  t = await startTestApp();
  tenant = await provisionTenant(t.app, 'PLATA');
  other = await provisionTenant(t.app, 'PLATB');
  const db = t.database!.db;
  const [user] = await db
    .insert(users)
    .values({
      email: adminEmail,
      emailNormalized: adminEmail,
      displayName: 'Platform Operator',
      passwordHash: await hashPassword(OWNER_PASSWORD),
    })
    .returning();
  await db.insert(platformAdmins).values({ userId: user!.id });
  admin = (await login(adminEmail)).session;
});
afterAll(async () => {
  await t?.close();
});

describe('access control', () => {
  it('restricts platform operations to platform administrators', async () => {
    const anonymous = new ApiSession(t.app);
    expect((await anonymous.get('/platform/tenants')).status).toBe(401);

    const owner = await ownerSession(t.app, tenant);
    const me = await owner.get<SessionInfo>('/auth/me');
    expect(me.body.platformAdmin).toBe(false);
    expect(me.body.impersonation).toBeNull();
    const denied = await owner.get<Problem>('/platform/tenants');
    expect(denied.status).toBe(403);
    expect(denied.body.code).toBe('PLATFORM_ADMIN_REQUIRED');
    const write = await owner.post<Problem>('/platform/plans', {
      code: 'X1',
      name: 'X',
      maxUsers: null,
      maxBranches: null,
      modules: [],
    });
    expect(write.body.code).toBe('PLATFORM_ADMIN_REQUIRED');

    const adminMe = await admin.get<SessionInfo>('/auth/me');
    expect(adminMe.status).toBe(200);
    expect(matchesComponent('SessionInfo', adminMe.body).ok).toBe(true);
    expect(adminMe.body.platformAdmin).toBe(true);
    expect(adminMe.body.activeOrganization).toBeNull();
  });

  it('lists every organization on the default plan with usage counts', async () => {
    const res = await admin.get<TenantList>('/platform/tenants?q=plat');
    expect(res.status).toBe(200);
    expect(matchesComponent('TenantList', res.body).ok).toBe(true);
    const row = res.body.items.find((i) => i.id === tenant.orgId)!;
    expect(row).toMatchObject({
      code: 'PLATA',
      status: 'ACTIVE',
      plan: { code: 'STANDARD' },
      activeUsers: 1,
      activeBranches: 1,
    });
    const detail = await admin.get<TenantDetail>(`/platform/tenants/${tenant.orgId}`);
    expect(matchesComponent('TenantDetail', detail.body).ok).toBe(true);
    expect(detail.body.members[0]).toMatchObject({ email: tenant.ownerEmail });
    expect(detail.body.members[0]!.roles.length).toBeGreaterThan(0);
    expect((await admin.get(`/platform/tenants/${randomUUID()}`)).status).toBe(404);
  });
});

describe('workspace applications', () => {
  let paidPlan: SubscriptionPlan;
  const application = (code: string, email: string) => ({
    planId: paidPlan.id,
    planVersion: paidPlan.version,
    proofMime: 'application/pdf',
    proofBase64: Buffer.from('%PDF-1.4 test receipt').toString('base64'),
    organizationCode: code,
    organizationName: `${code} Traders`,
    baseCurrency: 'PKR',
    timezone: 'Asia/Karachi',
    ownerEmail: email,
    ownerDisplayName: `${code} Owner`,
    ownerPassword: OWNER_PASSWORD,
  });

  it('approves an application into a working organization on the chosen plan', async () => {
    const plan = await admin.post<SubscriptionPlan>('/platform/plans', {
      code: 'STARTER',
      isPublic: true,
      name: 'Starter',
      description: 'Small shops',
      monthlyPrice: '2500.00',
      currency: 'PKR',
      paymentInstructions: 'Transfer to the test account.',
      maxUsers: 3,
      maxBranches: 1,
      modules: ['sales', 'catalog', 'pos'],
    });
    paidPlan = plan.body;
    expect(plan.status).toBe(201);
    expect(plan.body.modules).toEqual(['catalog', 'sales', 'pos']);

    const email = `apply-${randomUUID().slice(0, 8)}@test.local`;
    const visitor = new ApiSession(t.app);
    const receipt = await visitor.post<{ id: string; status: string }>(
      '/tenant-applications',
      application('NEWCO', email),
    );
    expect(receipt.status).toBe(201);
    expect(receipt.body).toEqual({ id: receipt.body.id, status: 'PENDING' });

    // Not provisioned yet: the applicant cannot sign in, and duplicates are refused.
    expect((await new ApiSession(t.app).login(email, OWNER_PASSWORD)).status).toBe(401);
    const dupCode = await visitor.post<Problem>(
      '/tenant-applications',
      application('NEWCO', `x-${email}`),
    );
    expect(dupCode.status).toBe(409);
    expect(dupCode.body.code).toBe('ORGANIZATION_CODE_TAKEN');
    const dupEmail = await visitor.post<Problem>(
      '/tenant-applications',
      application('NEWCO2', email),
    );
    expect(dupEmail.body.code).toBe('APPLICATION_PENDING');
    const takenOrg = await visitor.post<Problem>(
      '/tenant-applications',
      application('PLATA', `y-${email}`),
    );
    expect(takenOrg.body.code).toBe('ORGANIZATION_CODE_TAKEN');

    const pending = await admin.get<TenantApplicationList>(
      '/platform/tenant-applications?status=PENDING',
    );
    expect(matchesComponent('TenantApplicationList', pending.body).ok).toBe(true);
    const item = pending.body.items.find((a) => a.id === receipt.body.id)!;
    expect(item).toMatchObject({ organizationCode: 'NEWCO', ownerAccountExists: false });

    const stale = await admin.post<Problem>(`/platform/tenant-applications/${item.id}/approve`, {
      planId: plan.body.id,
      version: item.version + 1,
    });
    expect(stale.status).toBe(409);
    const unverified = await admin.post<Problem>(
      `/platform/tenant-applications/${item.id}/approve`,
      {
        planId: plan.body.id,
        version: item.version,
      },
    );
    expect(unverified.body.code).toBe('PAYMENT_PROOF_REQUIRED');
    const proof = await admin.get<{ mime: string; base64: string }>(
      `/platform/tenant-applications/${item.id}/proof`,
    );
    expect(proof.status).toBe(200);
    expect(proof.body.base64).toBe(application('NEWCO', email).proofBase64);
    expect((await visitor.get(`/platform/tenant-applications/${item.id}/proof`)).status).toBe(401);
    const approved = await admin.post<Tenant>(`/platform/tenant-applications/${item.id}/approve`, {
      planId: plan.body.id,
      version: item.version,
      paymentVerified: true,
    });
    expect(approved.status).toBe(200);
    expect(approved.body).toMatchObject({
      code: 'NEWCO',
      status: 'ACTIVE',
      plan: { code: 'STARTER' },
    });

    const again = await admin.post<Problem>(`/platform/tenant-applications/${item.id}/approve`, {
      planId: plan.body.id,
      version: item.version + 1,
    });
    expect(again.body.code).toBe('APPLICATION_NOT_PENDING');

    const [stored] = await t
      .database!.db.select()
      .from(tenantApplications)
      .where(eq(tenantApplications.id, item.id));
    expect(stored).toMatchObject({
      status: 'APPROVED',
      ownerPasswordHash: null,
      orgId: approved.body.id,
    });

    const { info } = await login(email);
    expect(info.activeOrganization?.code).toBe('NEWCO');
    // The STARTER plan removes modules it does not include.
    expect(info.permissions).toContain('sales.read');
    expect(info.permissions).not.toContain('inventory.read');
    expect(info.permissions).toContain('organization.manage');
  });

  it('publishes plans and starts a trial with an enforced expiry', async () => {
    const trial = await admin.post<SubscriptionPlan>('/platform/plans', {
      code: 'TEST-TRIAL',
      isPublic: true,
      name: 'Test trial',
      trialDays: 7,
      maxUsers: 2,
      maxBranches: 1,
      modules: ['sales'],
    });
    expect(trial.status).toBe(201);
    const visitor = new ApiSession(t.app);
    const publicPlans = await visitor.get<{ items: { id: string; version: number }[] }>(
      '/public/plans',
    );
    expect(publicPlans.status).toBe(200);
    expect(publicPlans.body.items.some((p) => p.id === trial.body.id)).toBe(true);
    const email = `trial-${randomUUID().slice(0, 8)}@test.local`;
    const receipt = await visitor.post<{ id: string; status: string }>('/tenant-applications', {
      ...application('TRIALCO', email),
      planId: trial.body.id,
      planVersion: trial.body.version,
    });
    expect(receipt.status).toBe(201);
    expect(receipt.body.status).toBe('APPROVED');
    const { session, info } = await login(email);
    expect(info.activeOrganization?.code).toBe('TRIALCO');
    const orgId = info.activeOrganization!.id;
    const [account] = await t
      .database!.db.select()
      .from(tenantAccounts)
      .where(eq(tenantAccounts.orgId, orgId));
    expect(account!.trialEndsAt!.getTime()).toBeGreaterThan(Date.now());
    await t
      .database!.db.update(tenantAccounts)
      .set({ trialEndsAt: new Date(Date.now() - 1000) })
      .where(eq(tenantAccounts.orgId, orgId));
    const me = await session.get<SessionInfo>('/auth/me');
    expect(me.body.activeOrganization).toBeNull();
    expect(
      (await session.put('/auth/session/context', { organizationId: orgId, branchId: null }))
        .status,
    ).toBe(403);
  });

  it('rejects an application with a reason and discards the password hash', async () => {
    const visitor = new ApiSession(t.app);
    const email = `reject-${randomUUID().slice(0, 8)}@test.local`;
    const receipt = await visitor.post<{ id: string }>(
      '/tenant-applications',
      application('NOPE', email),
    );
    const list = await admin.get<TenantApplicationList>(
      '/platform/tenant-applications?status=PENDING',
    );
    const item = list.body.items.find((a) => a.id === receipt.body.id)!;
    const rejected = await admin.post<TenantApplication>(
      `/platform/tenant-applications/${item.id}/reject`,
      { reason: 'Duplicate business', version: item.version },
    );
    expect(rejected.status).toBe(200);
    expect(rejected.body).toMatchObject({
      status: 'REJECTED',
      decisionReason: 'Duplicate business',
    });
    const [stored] = await t
      .database!.db.select({ hash: tenantApplications.ownerPasswordHash })
      .from(tenantApplications)
      .where(eq(tenantApplications.id, item.id));
    expect(stored!.hash).toBeNull();
    // The code is free again for a new application.
    const retry = await visitor.post('/tenant-applications', application('NOPE', `again-${email}`));
    expect(retry.status).toBe(201);
  });
});

describe('plans and entitlements', () => {
  it('limits users and branches and removes modules outside the plan', async () => {
    const lite = await admin.post<SubscriptionPlan>('/platform/plans', {
      code: 'LITE',
      name: 'Lite',
      maxUsers: 1,
      maxBranches: 1,
      modules: ['catalog'],
    });
    expect(lite.status).toBe(201);
    const dup = await admin.post<Problem>('/platform/plans', {
      code: 'LITE',
      name: 'Lite 2',
      maxUsers: null,
      maxBranches: null,
      modules: [],
    });
    expect(dup.body.code).toBe('DUPLICATE_CODE');

    const before = await tenantRecord(other.orgId);
    const moved = await admin.put<Tenant>(`/platform/tenants/${other.orgId}/plan`, {
      planId: lite.body.id,
      version: before.version,
    });
    expect(moved.status).toBe(200);
    expect(moved.body.plan.code).toBe('LITE');

    const owner = await ownerSession(t.app, other);
    const me = await owner.get<SessionInfo>('/auth/me');
    expect(me.body.permissions).toContain('catalog.read');
    expect(me.body.permissions).not.toContain('pos.sell');
    const gated = await owner.get<Problem>('/inventory/items');
    expect(gated.status).toBe(403);
    expect(gated.body.code).toBe('PERMISSION_DENIED');
    expect((await owner.get('/products')).status).toBe(200);

    const user = await owner.post<Problem>('/users', {
      email: `extra-${randomUUID().slice(0, 8)}@test.local`,
      displayName: 'Extra',
      initialPassword: OWNER_PASSWORD,
      roleAssignments: [],
    });
    expect(user.status).toBe(422);
    expect(user.body.code).toBe('PLAN_LIMIT_REACHED');
    const branch = await owner.post<Problem>('/branches', { code: 'B2', name: 'Second' });
    expect(branch.body.code).toBe('PLAN_LIMIT_REACHED');

    // Plans are versioned: raising a limit publishes a new revision and the tenant keeps the old
    // terms until an administrator moves it.
    const raised = await admin.patch<SubscriptionPlan>(`/platform/plans/${lite.body.id}`, {
      maxBranches: 2,
      version: lite.body.version,
    });
    expect(raised.status).toBe(200);
    expect(raised.body.revision).toBe(2);
    expect(raised.body.id).not.toBe(lite.body.id);
    expect(raised.body.code).toBe('LITE');
    expect((await owner.post<Problem>('/branches', { code: 'B2', name: 'Second' })).status).toBe(
      422,
    );
    const stale = await admin.patch<Problem>(`/platform/plans/${lite.body.id}`, {
      maxBranches: 3,
      version: lite.body.version + 1,
    });
    expect(stale.body.code).toBe('PLAN_SUPERSEDED');
    const retired = await admin.put<Problem>(`/platform/tenants/${other.orgId}/plan`, {
      planId: lite.body.id,
      version: (await tenantRecord(other.orgId)).version,
    });
    expect(retired.body.code).toBe('PLAN_SUPERSEDED');
    const upgraded = await admin.put<Tenant>(`/platform/tenants/${other.orgId}/plan`, {
      planId: raised.body.id,
      version: (await tenantRecord(other.orgId)).version,
    });
    expect(upgraded.status).toBe(200);
    expect((await owner.post('/branches', { code: 'B2', name: 'Second' })).status).toBe(201);
    // Lowering below usage no longer blocks: it only affects tenants moved to the new revision.
    const lowered = await admin.patch<SubscriptionPlan>(`/platform/plans/${raised.body.id}`, {
      maxBranches: 1,
      version: raised.body.version,
    });
    expect(lowered.body.revision).toBe(3);
    expect((await tenantRecord(other.orgId)).plan.id).toBe(raised.body.id);
    const downgrade = await admin.put<Problem>(`/platform/tenants/${other.orgId}/plan`, {
      planId: lowered.body.id,
      version: (await tenantRecord(other.orgId)).version,
    });
    expect(downgrade.body.code).toBe('PLAN_LIMIT_EXCEEDED');

    // A plan below current usage cannot be chosen.
    const tiny = await admin.post<SubscriptionPlan>('/platform/plans', {
      code: 'TINY',
      name: 'Tiny',
      maxUsers: 1,
      maxBranches: 1,
      modules: [],
    });
    const current = await tenantRecord(other.orgId);
    const refused = await admin.put<Problem>(`/platform/tenants/${other.orgId}/plan`, {
      planId: tiny.body.id,
      version: current.version,
    });
    expect(refused.body.code).toBe('PLAN_LIMIT_EXCEEDED');

    // Inactive plans cannot be chosen; the default plan cannot be deactivated.
    const inactive = await admin.patch<SubscriptionPlan>(`/platform/plans/${tiny.body.id}`, {
      status: 'INACTIVE',
      version: tiny.body.version,
    });
    expect(inactive.body.status).toBe('INACTIVE');
    const toInactive = await admin.put<Problem>(`/platform/tenants/${tenant.orgId}/plan`, {
      planId: tiny.body.id,
      version: (await tenantRecord(tenant.orgId)).version,
    });
    expect(toInactive.body.code).toBe('PLAN_INACTIVE');
    const standard = await standardPlan();
    const keepDefault = await admin.patch<Problem>(`/platform/plans/${standard.id}`, {
      status: 'INACTIVE',
      version: standard.version,
    });
    expect(keepDefault.body.code).toBe('DEFAULT_PLAN_REQUIRED');

    // Back to the full plan restores the modules on the next request.
    const restored = await admin.put<Tenant>(`/platform/tenants/${other.orgId}/plan`, {
      planId: standard.id,
      version: current.version,
    });
    expect(restored.status).toBe(200);
    expect((await owner.get('/inventory/items')).status).toBe(200);
  });

  it('moves the default flag to another plan', async () => {
    const plan = await admin.post<SubscriptionPlan>('/platform/plans', {
      code: 'DEFAULT2',
      name: 'Default two',
      maxUsers: null,
      maxBranches: null,
      modules: ['catalog'],
    });
    const made = await admin.patch<SubscriptionPlan>(`/platform/plans/${plan.body.id}`, {
      isDefault: true,
      version: plan.body.version,
    });
    expect(made.body.isDefault).toBe(true);
    const list = await admin.get<SubscriptionPlanList>('/platform/plans');
    expect(list.body.items.filter((p) => p.isDefault).map((p) => p.code)).toEqual(['DEFAULT2']);
    const standard = list.body.items.find((p) => p.code === 'STANDARD')!;
    await admin.patch(`/platform/plans/${standard.id}`, {
      isDefault: true,
      version: standard.version,
    });
    expect((await standardPlan()).isDefault).toBe(true);
  });
});

describe('suspension', () => {
  it('removes member access while suspended and restores it on reactivation', async () => {
    const owner = await ownerSession(t.app, tenant);
    expect((await owner.get('/organization')).status).toBe(200);
    const record = await tenantRecord(tenant.orgId);
    const suspended = await admin.post<Tenant>(`/platform/tenants/${tenant.orgId}/suspend`, {
      reason: 'Invoice overdue',
      version: record.version,
    });
    expect(suspended.status).toBe(200);
    expect(suspended.body).toMatchObject({
      status: 'SUSPENDED',
      suspensionReason: 'Invoice overdue',
    });

    const blocked = await owner.get<Problem>('/organization');
    expect(blocked.status).toBe(403);
    expect(blocked.body.code).toBe('ORGANIZATION_CONTEXT_REQUIRED');
    expect((await owner.get<SessionInfo>('/auth/me')).body.activeOrganization).toBeNull();

    const twice = await admin.post<Problem>(`/platform/tenants/${tenant.orgId}/suspend`, {
      reason: 'Again',
      version: suspended.body.version,
    });
    expect(twice.body.code).toBe('TENANT_ALREADY_SUSPENDED');
    const impersonate = await admin.post<Problem>(
      `/platform/tenants/${tenant.orgId}/impersonation`,
      {
        userId: null,
        reason: 'Support ticket',
      },
    );
    expect(impersonate.body.code).toBe('TENANT_SUSPENDED');
    const filtered = await admin.get<TenantList>('/platform/tenants?status=SUSPENDED');
    expect(filtered.body.items.map((i) => i.id)).toContain(tenant.orgId);

    const stale = await admin.post<Problem>(`/platform/tenants/${tenant.orgId}/reactivate`, {
      version: record.version,
    });
    expect(stale.status).toBe(409);
    const active = await admin.post<Tenant>(`/platform/tenants/${tenant.orgId}/reactivate`, {
      version: suspended.body.version,
    });
    expect(active.body.status).toBe('ACTIVE');
    // The organization is selected again after switching back to it.
    const switched = await owner.put<SessionInfo>('/auth/session/context', {
      organizationId: tenant.orgId,
      branchId: null,
    });
    expect(switched.status).toBe(200);
    expect((await owner.get('/organization')).status).toBe(200);

    const audit = await t
      .database!.db.select({ action: auditEvents.action, reason: auditEvents.reason })
      .from(auditEvents)
      .where(and(eq(auditEvents.orgId, tenant.orgId), eq(auditEvents.entityType, 'organization')));
    expect(audit.map((a) => a.action)).toEqual(
      expect.arrayContaining(['platform.tenant_suspended', 'platform.tenant_reactivated']),
    );
  });
});

describe('impersonation', () => {
  it('opens a read-only workspace session and returns to the administrator', async () => {
    const { session: operator } = await login(adminEmail);
    const adminCookie = operator.sessionCookie!;
    const started = await operator.post<SessionInfo>(
      `/platform/tenants/${tenant.orgId}/impersonation`,
      { userId: null, reason: 'Support ticket 42' },
    );
    expect(started.status).toBe(200);
    expect(matchesComponent('SessionInfo', started.body).ok).toBe(true);
    expect(started.body).toMatchObject({
      user: { email: tenant.ownerEmail },
      platformAdmin: false,
      activeOrganization: { id: tenant.orgId },
      impersonation: { impersonator: { email: adminEmail }, reason: 'Support ticket 42' },
    });
    expect(started.body.memberships.map((m) => m.organization.id)).toEqual([tenant.orgId]);
    const impersonationCookie = operator.sessionCookie!;
    await operator.refreshCsrf(); // CSRF tokens are bound to the (new) session
    expect(impersonationCookie).not.toBe(adminCookie);

    // The administrator's previous session was revoked.
    const stale = new ApiSession(t.app);
    stale.setCookie('erp_session', adminCookie);
    expect((await stale.get('/auth/me')).status).toBe(401);

    // Reads work; writes and platform operations do not.
    expect((await operator.get('/organization')).status).toBe(200);
    const write = await operator.post<Problem>('/branches', { code: 'IMP', name: 'Nope' });
    expect(write.status).toBe(403);
    expect(write.body.code).toBe('IMPERSONATION_READ_ONLY');
    const platform = await operator.get<Problem>('/platform/tenants');
    expect(platform.body.code).toBe('PLATFORM_ADMIN_REQUIRED');
    const escape = await operator.put<Problem>('/auth/session/context', {
      organizationId: other.orgId,
      branchId: null,
    });
    expect(escape.status).toBe(403);
    expect(escape.body.code).toBe('IMPERSONATION_SCOPE');
    const branchSwitch = await operator.put('/auth/session/context', {
      organizationId: tenant.orgId,
      branchId: tenant.branchId,
    });
    expect(branchSwitch.status).toBe(200);

    const ended = await operator.request<SessionInfo>('DELETE', '/platform/impersonation');
    expect(ended.status).toBe(200);
    await operator.refreshCsrf();
    expect(ended.body).toMatchObject({
      platformAdmin: true,
      impersonation: null,
      user: { email: adminEmail },
    });
    expect((await operator.get('/platform/tenants')).status).toBe(200);
    const dead = new ApiSession(t.app);
    dead.setCookie('erp_session', impersonationCookie);
    expect((await dead.get('/auth/me')).status).toBe(401);
    const notImpersonating = await operator.request<Problem>('DELETE', '/platform/impersonation');
    expect(notImpersonating.body.code).toBe('NOT_IMPERSONATING');

    const events = await t
      .database!.db.select({
        action: auditEvents.action,
        reason: auditEvents.reason,
        actor: auditEvents.actorUserId,
      })
      .from(auditEvents)
      .where(and(eq(auditEvents.orgId, tenant.orgId), eq(auditEvents.entityType, 'session')));
    const startedEvent = events.find((e) => e.action === 'platform.impersonation_started');
    expect(startedEvent?.reason).toBe('Support ticket 42');
    expect(events.some((e) => e.action === 'platform.impersonation_ended')).toBe(true);
    const [impSession] = await t
      .database!.db.select()
      .from(sessions)
      .where(eq(sessions.id, await sessionIdOf(impersonationCookie)));
    expect(impSession).toMatchObject({
      revokedReason: 'impersonation_ended',
      impersonationReason: 'Support ticket 42',
    });
  });

  it('ends the impersonation when the administrator loses platform access', async () => {
    const db = t.database!.db;
    const email = `temp-admin-${randomUUID().slice(0, 8)}@test.local`;
    const [user] = await db
      .insert(users)
      .values({
        email,
        emailNormalized: email,
        displayName: 'Temp operator',
        passwordHash: await hashPassword(OWNER_PASSWORD),
      })
      .returning();
    await db.insert(platformAdmins).values({ userId: user!.id });
    const { session } = await login(email);
    const started = await session.post(`/platform/tenants/${other.orgId}/impersonation`, {
      userId: null,
      reason: 'Check settings',
    });
    expect(started.status).toBe(200);
    await db.delete(platformAdmins).where(eq(platformAdmins.userId, user!.id));
    expect((await session.get('/auth/me')).status).toBe(401);
  });
});

async function sessionIdOf(cookie: string): Promise<string> {
  const { createHash } = await import('node:crypto');
  const hash = createHash('sha256').update(cookie).digest('hex');
  const [row] = await t
    .database!.db.select({ id: sessions.id })
    .from(sessions)
    .where(eq(sessions.tokenHash, hash));
  return row!.id;
}

describe('commercial plans and transactional quotas', () => {
  beforeAll(async () => {
    // Earlier scenarios already use four of the public signup allowance for the test address.
    await t
      .database!.db.update(tenantApplications)
      .set({ createdAt: new Date(Date.now() - 7200000) });
  });
  it('keeps plans private until published and starts free plans without proof or expiry', async () => {
    const created = await admin.post<SubscriptionPlan>('/platform/plans', {
      code: 'BASIC-FREE',
      name: 'Basic Free',
      monthlyPrice: '0',
      normalPrice: '5000',
      maxUsers: 1,
      maxBranches: 1,
      maxParties: 5,
      maxDailyTransactions: 50,
      maxStorageMb: 100,
      modules: ['parties'],
    });
    expect(created.status).toBe(201);
    const visitor = new ApiSession(t.app);
    const request = {
      planId: created.body.id,
      planVersion: created.body.version,
      organizationCode: 'FREECO',
      organizationName: 'Free test',
      baseCurrency: 'PKR',
      timezone: 'Asia/Karachi',
      ownerEmail: `free-${randomUUID()}@test.local`,
      ownerDisplayName: 'Free Owner',
      ownerPassword: OWNER_PASSWORD,
    };
    expect(
      (await visitor.get<{ items: { id: string }[] }>('/public/plans')).body.items.some(
        (p) => p.id === created.body.id,
      ),
    ).toBe(false);
    expect((await visitor.post<Problem>('/tenant-applications', request)).body.code).toBe(
      'PLAN_UNAVAILABLE',
    );
    const published = await admin.patch<SubscriptionPlan>(`/platform/plans/${created.body.id}`, {
      version: created.body.version,
      isPublic: true,
    });
    expect(published.status).toBe(200);
    expect((await visitor.post<Problem>('/tenant-applications', request)).body.code).toBe(
      'PLAN_CHANGED',
    );
    const receipt = await visitor.post<{ status: string }>('/tenant-applications', {
      ...request,
      planVersion: published.body.version,
    });
    expect(receipt.status).toBe(201);
    expect(receipt.body.status).toBe('APPROVED');
    const { info } = await login(request.ownerEmail);
    const [account] = await t
      .database!.db.select()
      .from(tenantAccounts)
      .where(eq(tenantAccounts.orgId, info.activeOrganization!.id));
    expect(account!.trialEndsAt).toBeNull();
    const hidden = await admin.patch<SubscriptionPlan>(`/platform/plans/${created.body.id}`, {
      version: published.body.version,
      isPublic: false,
    });
    expect(hidden.status).toBe(200);
    expect((await login(request.ownerEmail)).info.activeOrganization?.id).toBe(account!.orgId);
  });

  it('supports paid introductory trials and validates normal prices and publication', async () => {
    const draft = {
      code: 'PAID-INTRO',
      name: 'Premium',
      monthlyPrice: '5000',
      normalPrice: '10000',
      billingInterval: 'YEAR',
      trialDays: 15,
      isPublic: true,
      maxUsers: 3,
      maxBranches: 1,
      modules: ['sales'],
    };
    const invalid = await admin.post<Problem>('/platform/plans', {
      ...draft,
      normalPrice: '4999.99',
    });
    expect(invalid.body.code).toBe('INVALID_PLAN_PRICE');
    expect(
      (await admin.post<Problem>('/platform/plans', { ...draft, trialDays: null })).body.code,
    ).toBe('INVALID_PLAN_PRICE');
    const created = await admin.post<SubscriptionPlan>('/platform/plans', draft);
    expect(created.status).toBe(201);
    expect(created.body.billingInterval).toBe('YEAR');
    const visitor = new ApiSession(t.app);
    const email = `intro-${randomUUID()}@test.local`;
    const receipt = await visitor.post<{ status: string }>('/tenant-applications', {
      planId: created.body.id,
      planVersion: created.body.version,
      organizationCode: 'INTROCO',
      organizationName: 'Intro test',
      baseCurrency: 'PKR',
      timezone: 'Asia/Karachi',
      ownerEmail: email,
      ownerDisplayName: 'Trial Owner',
      ownerPassword: OWNER_PASSWORD,
    });
    expect(receipt.status).toBe(201);
    expect(receipt.body.status).toBe('APPROVED');
    const { info } = await login(email);
    const orgId = info.activeOrganization!.id;
    const [account] = await t
      .database!.db.select()
      .from(tenantAccounts)
      .where(eq(tenantAccounts.orgId, orgId));
    expect(account!.trialEndsAt!.getTime()).toBeGreaterThan(Date.now() + 14 * 86400000);
    // Explicit operator assignment activates the paid plan; it does not grant another trial.
    const record = await tenantRecord(orgId);
    expect(
      (
        await admin.put(`/platform/tenants/${orgId}/plan`, {
          planId: created.body.id,
          version: record.version,
        })
      ).status,
    ).toBe(200);
    const [activated] = await t
      .database!.db.select()
      .from(tenantAccounts)
      .where(eq(tenantAccounts.orgId, orgId));
    expect(activated!.trialEndsAt).toBeNull();
  });

  it('serializes daily quotas, rolls back rejected writes, shares party capacity and enforces storage', async () => {
    const target = await provisionTenant(t.app, 'QUOTACO');
    const owner = await ownerSession(t.app, target);
    let plan = (
      await admin.post<SubscriptionPlan>('/platform/plans', {
        code: 'QUOTA',
        name: 'Quota',
        maxUsers: 3,
        maxBranches: 5,
        maxParties: 2,
        maxDailyTransactions: 1,
        maxStorageMb: 0,
        modules: ['parties', 'catalog'],
      })
    ).body;
    const record = await tenantRecord(target.orgId);
    expect(
      (
        await admin.put(`/platform/tenants/${target.orgId}/plan`, {
          planId: plan.id,
          version: record.version,
        })
      ).status,
    ).toBe(200);
    await owner.refreshCsrf();
    const concurrent = await Promise.all(
      ['ONE', 'TWO'].map((code) =>
        owner.post<{ id: string; code: string }>('/customers', { code, name: code }),
      ),
    );
    expect(concurrent.map((r) => r.status).sort()).toEqual([201, 422]);
    const winner = concurrent.find((r) => r.status === 201)!.body;
    const usage = async () =>
      (
        await t
          .database!.db.select()
          .from(tenantDailyUsage)
          .where(eq(tenantDailyUsage.orgId, target.orgId))
      )[0]!.operations;
    expect(await usage()).toBe(1);
    expect(
      await t
        .database!.db.select()
        .from(parties)
        .where(and(eq(parties.orgId, target.orgId), eq(parties.isWalkIn, false))),
    ).toHaveLength(1);
    plan = (
      await admin.patch<SubscriptionPlan>(`/platform/plans/${plan.id}`, {
        version: plan.version,
        maxDailyTransactions: 5,
        maxParties: 1,
      })
    ).body;
    expect(plan.revision).toBe(2);
    expect(
      (
        await admin.put(`/platform/tenants/${target.orgId}/plan`, {
          planId: plan.id,
          version: (await tenantRecord(target.orgId)).version,
        })
      ).status,
    ).toBe(200);
    expect((await owner.post('/vendors', { partyId: winner.id })).status).toBe(201);
    expect(await usage()).toBe(2);
    const overParty = await owner.post<Problem>('/customers', {
      code: 'THREE',
      name: 'Third party',
    });
    expect(overParty.body.code).toBe('PLAN_LIMIT_REACHED');
    expect(await usage()).toBe(2);
    const stricter = await admin.patch<SubscriptionPlan>(`/platform/plans/${plan.id}`, {
      version: plan.version,
      maxParties: 0,
    });
    expect(stricter.status).toBe(200);
    expect(stricter.body.revision).toBe(3);
    // The tenant stays on the revision it was moved to.
    expect((await tenantRecord(target.orgId)).plan.id).toBe(plan.id);
    const logo = PNG.sync.write(new PNG({ width: 1, height: 1 })).toString('base64');
    const overStorage = await owner.patch<Problem>('/organization/branding', {
      style: 'classic',
      version: 1,
      logoPng: logo,
    });
    expect(overStorage.body.code).toBe('PLAN_LIMIT_REACHED');
    expect(
      (await owner.get<{ logoPng: string | null }>('/organization/branding')).body.logoPng,
    ).toBeNull();
    expect(await usage()).toBe(2);
    // A prior-day counter does not consume today's allowance.
    await t
      .database!.db.update(tenantDailyUsage)
      .set({ businessDate: '2000-01-01' })
      .where(eq(tenantDailyUsage.orgId, target.orgId));
    expect((await owner.post('/branches', { code: 'RESET', name: 'New day' })).status).toBe(201);
    const days = await t
      .database!.db.select()
      .from(tenantDailyUsage)
      .where(eq(tenantDailyUsage.orgId, target.orgId));
    expect(days.map((day) => day.operations).sort()).toEqual([1, 2]);
  });
});
