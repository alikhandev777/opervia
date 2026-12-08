/**
 * Phase 1 exit criteria: authentication, session security, organization isolation and RBAC,
 * exercised through the real HTTP stack against PostgreSQL.
 */
import { contractPermissionCodes } from '@erp/contracts/operation-map';
import { organizations, permissions } from '@erp/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PERMISSIONS } from '../src/core/security/permission-catalog.ts';
import { TenantProvisioningService } from '../src/modules/organization/public.ts';
import { matchesComponent, startTestApp, type TestApp } from './helpers/test-app.ts';
import {
  ApiSession,
  OWNER_PASSWORD,
  ownerSession,
  provisionTenant,
  type Tenant,
} from './helpers/session.ts';

type Json = Record<string, any>;
let t: TestApp;
let orgA: Tenant;
let orgB: Tenant;
let ownerA: ApiSession;
let ownerB: ApiSession;

beforeAll(async () => {
  t = await startTestApp();
  orgA = await provisionTenant(t.app, 'ORGA');
  orgB = await provisionTenant(t.app, 'ORGB');
  ownerA = await ownerSession(t.app, orgA);
  ownerB = await ownerSession(t.app, orgB);
});
afterAll(async () => {
  await t?.close();
});

async function createMember(
  owner: ApiSession,
  email: string,
  roleCode: string,
  branchId: string | null = null,
) {
  const roles = await owner.get<Json>('/roles?pageSize=50');
  const role = roles.body.items.find((r: Json) => r.code === roleCode);
  const res = await owner.post<Json>('/users', {
    email,
    displayName: email.split('@')[0],
    initialPassword: 'member-password-123',
    roleAssignments: [{ roleId: role.id, branchId }],
  });
  expect(res.status).toBe(201);
  return res.body;
}

it('upgrades a Phase 0 organization in place, exactly once across concurrent seed runs', async () => {
  const [legacy] = await t
    .database!.db.insert(organizations)
    .values({
      code: 'LEGACY',
      name: 'Original organization',
      timezone: 'UTC',
      baseCurrency: 'USD',
    })
    .returning();
  const input = {
    code: 'LEGACY',
    name: 'Demo organization',
    timezone: 'Asia/Karachi',
    baseCurrency: 'PKR',
    owner: { email: 'legacy-owner@example.test', displayName: 'Owner', password: OWNER_PASSWORD },
  };
  const provisioning = t.app.get(TenantProvisioningService, { strict: false });
  const results = await Promise.all([provisioning.provision(input), provisioning.provision(input)]);
  expect(results.map((r) => r.created).sort()).toEqual([false, true]);
  expect(results.map((r) => r.orgId)).toEqual([legacy!.id, legacy!.id]);
  const session = new ApiSession(t.app);
  const signedIn = await session.login(input.owner.email, OWNER_PASSWORD);
  expect(signedIn.body.activeOrganization).toMatchObject({
    id: legacy!.id,
    name: legacy!.name,
    baseCurrency: 'USD',
    timezone: 'UTC',
  });
  expect((await session.get<Json>('/fiscal-years')).body.items).toHaveLength(1);
});

it('keeps branding tenant-scoped, validates uploaded images, and rejects stale or unauthorized edits', async () => {
  const path = '/organization/branding';
  const initial = { style: 'classic', logoPng: null, version: 1 };
  expect((await ownerA.get(path)).body).toMatchObject(initial);
  expect(
    (await ownerA.patch(path, { version: 1, style: 'woodland', logoPng: 'bm90IGFuIGltYWdl' }))
      .status,
  ).toBe(422);
  const writes = await Promise.all(
    ['woodland', 'maritime'].map((style) => ownerA.patch<Json>(path, { version: 1, style })),
  );
  expect(writes.map((r) => r.status).sort()).toEqual([200, 409]);
  const saved = writes.find((r) => r.status === 200)!.body;
  expect((await ownerB.get(path)).body).toMatchObject({ ...initial, organizationId: orgB.orgId });
  expect(
    (
      await ownerA.patch(
        path,
        { style: 'classic', version: 2 },
        { 'x-organization-id': orgB.orgId },
      )
    ).status,
  ).toBe(403);
  await createMember(ownerA, 'branding-reader@test.local', 'auditor');
  const viewer = new ApiSession(t.app);
  await viewer.login('branding-reader@test.local', 'member-password-123');
  expect((await viewer.get(path)).body).toEqual(saved);
  expect((await viewer.patch(path, { style: 'classic', version: 2 })).status).toBe(403);
});

describe('permission catalog', () => {
  it('database catalog, code catalog and contract permissions agree', async () => {
    const rows = await t.database!.db.select().from(permissions);
    expect(rows.map((r) => r.code).sort()).toEqual([...PERMISSIONS].sort());
    for (const code of contractPermissionCodes)
      expect(PERMISSIONS as readonly string[]).toContain(code);
  });
});

describe('login and sessions', () => {
  it('signs in with an HttpOnly session cookie and returns the session', async () => {
    const s = new ApiSession(t.app);
    await s.refreshCsrf();
    const res = await t.app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: {
        cookie: `erp_csrf=${s.csrfToken}`,
        'x-csrf-token': s.csrfToken as string,
        'content-type': 'application/json',
      },
      payload: JSON.stringify({ email: orgA.ownerEmail.toUpperCase(), password: OWNER_PASSWORD }),
    });
    expect(res.statusCode).toBe(200);
    const cookie = res.cookies.find((c) => c.name === 'erp_session');
    expect(cookie).toMatchObject({ httpOnly: true, sameSite: 'Lax', path: '/' });
    const body = res.json();
    expect(matchesComponent('SessionInfo', body).ok).toBe(true);
    expect(body.activeOrganization.code).toBe('ORGA');
    expect(body.permissions).toContain('journal.post');
  });

  it('rejects bad credentials identically for wrong passwords and unknown emails', async () => {
    const wrong = await new ApiSession(t.app).login(orgA.ownerEmail, 'not-the-password');
    const unknown = await new ApiSession(t.app).login('nobody@test.local', 'not-the-password');
    for (const res of [wrong, unknown]) {
      expect(res.status).toBe(401);
      expect(res.body).toMatchObject({
        code: 'INVALID_CREDENTIALS',
        detail: 'Email or password is incorrect.',
      });
    }
  });

  it('throttles repeated failures per email, even for the correct password', async () => {
    const member = await createMember(ownerA, 'throttle@test.local', 'auditor');
    for (let i = 0; i < 5; i++) {
      expect((await new ApiSession(t.app).login(member.email, 'wrong-password')).status).toBe(401);
    }
    const blocked = await new ApiSession(t.app).login(member.email, 'member-password-123');
    expect(blocked.status).toBe(429);
    expect(blocked.body.code).toBe('LOGIN_THROTTLED');
  });

  it('binds CSRF tokens to the session: a pre-login token is rejected after login', async () => {
    const s = new ApiSession(t.app);
    const anonymousToken = await s.refreshCsrf();
    await s.login(orgA.ownerEmail, OWNER_PASSWORD);
    const res = await t.app.inject({
      method: 'POST',
      url: '/api/v1/branches',
      headers: {
        cookie: `erp_session=${s.sessionCookie}; erp_csrf=${anonymousToken}`,
        'x-csrf-token': anonymousToken,
        'content-type': 'application/json',
      },
      payload: JSON.stringify({ code: 'NOPE', name: 'Nope' }),
    });
    expect(res.statusCode).toBe(403);
    expect(res.json().code).toBe('CSRF_INVALID');
  });

  it('revokes the session on logout and on re-login (rotation)', async () => {
    const s = await ownerSession(t.app, orgA);
    const firstCookie = s.sessionCookie as string;
    await s.login(orgA.ownerEmail, OWNER_PASSWORD);
    const reused = new ApiSession(t.app);
    reused.setCookie('erp_session', firstCookie);
    expect((await reused.get('/auth/me')).status).toBe(401);

    expect((await s.logout()).status).toBe(204);
    expect((await s.get('/auth/me')).status).toBe(401);
  });

  it('requires a session for organization operations', async () => {
    const res = await new ApiSession(t.app).get<Json>('/accounts');
    expect(res.status).toBe(401);
    expect(res.body.code).toBe('UNAUTHENTICATED');
  });
});

describe('organization isolation', () => {
  it('lists only the active organization data', async () => {
    const a = await ownerA.get<Json>('/branches');
    const b = await ownerB.get<Json>('/branches');
    expect(a.body.items.map((x: Json) => x.id)).not.toContain(b.body.items[0].id);
    const users = await ownerA.get<Json>('/users');
    expect(users.body.items.map((u: Json) => u.email)).not.toContain(orgB.ownerEmail);
  });

  it('returns 404 for guessed ids of another organization (read and write)', async () => {
    const bAccount = (await ownerB.get<Json>('/accounts?q=1000')).body.items[0];
    const bBranch = (await ownerB.get<Json>('/branches')).body.items[0];
    const bRole = (await ownerB.get<Json>('/roles')).body.items[0];
    const bUser = (await ownerB.get<Json>('/users')).body.items[0];
    for (const path of [
      `/accounts/${bAccount.id}`,
      `/branches/${bBranch.id}`,
      `/roles/${bRole.id}`,
      `/users/${bUser.id}`,
    ]) {
      const res = await ownerA.get<Json>(path);
      expect(res.status, path).toBe(404);
    }
    const patch = await ownerA.patch<Json>(`/accounts/${bAccount.id}`, {
      name: 'Hijacked',
      version: bAccount.version,
    });
    expect(patch.status).toBe(404);
    expect((await ownerB.get<Json>(`/accounts/${bAccount.id}`)).body.name).not.toBe('Hijacked');
  });

  it('rejects cross-organization references in writes', async () => {
    const bAccount = (await ownerB.get<Json>('/accounts?q=1000')).body.items[0];
    const aEquity = (await ownerA.get<Json>('/accounts?q=3900')).body.items[0];
    const journal = await ownerA.post<Json>('/journal-entries', {
      businessDate: '2026-03-01',
      description: 'cross-tenant',
      lines: [
        { accountId: bAccount.id, debit: '10', credit: '0' },
        { accountId: aEquity.id, debit: '0', credit: '10' },
      ],
    });
    expect(journal.status).toBe(422);
    expect(journal.body.code).toBe('ACCOUNT_NOT_FOUND');

    const bRole = (await ownerB.get<Json>('/roles')).body.items[0];
    const member = await createMember(ownerA, 'isolation@test.local', 'auditor');
    const assign = await ownerA.put<Json>(`/users/${member.id}/role-assignments`, {
      assignments: [{ roleId: bRole.id, branchId: null }],
    });
    expect(assign.status).toBe(422);
    expect(assign.body.code).toBe('ROLE_NOT_FOUND');
  });

  it('cannot switch into an organization without membership; scope hints must match', async () => {
    const denied = await ownerA.put<Json>('/auth/session/context', {
      organizationId: orgB.orgId,
      branchId: null,
    });
    expect(denied.status).toBe(403);
    expect(denied.body.code).toBe('ORGANIZATION_ACCESS_DENIED');
    const foreignBranch = await ownerA.put<Json>('/auth/session/context', {
      organizationId: orgA.orgId,
      branchId: orgB.branchId,
    });
    expect(foreignBranch.status).toBe(422);
    const mismatch = await ownerA.get<Json>('/accounts', { 'x-organization-id': orgB.orgId });
    expect(mismatch.status).toBe(403);
    expect(mismatch.body.code).toBe('SCOPE_MISMATCH');
    expect((await ownerA.get('/accounts', { 'x-organization-id': orgA.orgId })).status).toBe(200);
  });

  it('scopes the audit trail to the organization', async () => {
    const events = await ownerA.get<Json>('/audit-events?pageSize=200');
    expect(events.status).toBe(200);
    expect(matchesComponent('AuditEventList', events.body).ok).toBe(true);
    const bEvents = await ownerB.get<Json>('/audit-events?pageSize=200');
    const aIds = new Set(events.body.items.map((e: Json) => e.id));
    expect(bEvents.body.items.some((e: Json) => aIds.has(e.id))).toBe(false);
  });
});

describe('role-based access control', () => {
  it('enforces contract permissions per operation', async () => {
    await createMember(ownerA, 'auditor@test.local', 'auditor');
    const auditor = new ApiSession(t.app);
    expect((await auditor.login('auditor@test.local', 'member-password-123')).status).toBe(200);
    expect((await auditor.get('/journal-entries')).status).toBe(200);
    const denied = await auditor.post<Json>('/journal-entries', {
      businessDate: '2026-03-01',
      description: 'x',
      lines: [],
    });
    expect(denied.status).toBe(403);
    expect(denied.body).toMatchObject({
      code: 'PERMISSION_DENIED',
      detail: 'Missing permission: journal.create',
    });
  });

  it('applies branch-scoped role assignments only while that branch is active', async () => {
    const accountantRole = (await ownerA.get<Json>('/roles')).body.items.find(
      (r: Json) => r.code === 'accountant',
    );
    const member = await createMember(ownerA, 'branch-accountant@test.local', 'auditor');
    await ownerA.put(`/users/${member.id}/role-assignments`, {
      assignments: [{ roleId: accountantRole.id, branchId: orgA.branchId }],
    });
    const s = new ApiSession(t.app);
    const login = await s.login('branch-accountant@test.local', 'member-password-123');
    expect(login.body.permissions).not.toContain('journal.create');
    const switched = await s.put<Json>('/auth/session/context', {
      organizationId: orgA.orgId,
      branchId: orgA.branchId,
    });
    expect(switched.status).toBe(200);
    expect(switched.body.activeBranch.id).toBe(orgA.branchId);
    expect(switched.body.permissions).toContain('journal.create');
    expect(switched.body.permissions).not.toContain('accounting.account.manage');
    expect(
      (await s.get('/reports/trial-balance?fromDate=2026-01-01&toDate=2026-12-31')).status,
    ).toBe(403);
    const second = await ownerA.post<Json>('/branches', { code: 'EAST', name: 'East branch' });
    expect(second.status).toBe(201);
    const draft = {
      businessDate: '2026-03-01',
      description: 'Branch draft',
      kind: 'MANUAL',
      lines: [],
    };
    const own = await s.post<Json>('/journal-entries', draft);
    expect(own.status).toBe(201);
    expect(own.body.branchId).toBe(orgA.branchId);
    const other = await ownerA.post<Json>('/journal-entries', {
      ...draft,
      branchId: second.body.id,
    });
    expect(other.status).toBe(201);
    const list = await s.get<Json>('/journal-entries');
    expect(list.body.items.map((item: Json) => item.id)).toContain(own.body.id);
    expect(list.body.items.map((item: Json) => item.id)).not.toContain(other.body.id);
    expect((await s.get(`/journal-entries/${other.body.id}`)).status).toBe(404);
    expect(
      (
        await s.patch(`/journal-entries/${other.body.id}`, {
          version: other.body.version,
          description: 'Edited',
        })
      ).status,
    ).toBe(404);
    expect((await s.post('/journal-entries', { ...draft, branchId: second.body.id })).status).toBe(
      403,
    );
    expect(
      (
        await s.put('/auth/session/context', {
          organizationId: orgA.orgId,
          branchId: second.body.id,
        })
      ).status,
    ).toBe(422);
  });

  it('keeps at least one administrator and forbids changing your own membership', async () => {
    const me = (await ownerA.get<Json>('/auth/me')).body.user;
    const removeOwn = await ownerA.put<Json>(`/users/${me.id}/role-assignments`, {
      assignments: [],
    });
    expect(removeOwn.status).toBe(422);
    expect(removeOwn.body.code).toBe('LAST_ADMINISTRATOR');
    const self = await ownerA.patch<Json>(`/users/${me.id}`, { membershipStatus: 'INACTIVE' });
    expect(self.body.code).toBe('CANNOT_CHANGE_OWN_MEMBERSHIP');
    const owner = (await ownerA.get<Json>('/roles')).body.items.find(
      (r: Json) => r.code === 'owner',
    );
    const systemRole = await ownerA.patch<Json>(`/roles/${owner.id}`, {
      name: 'Renamed',
      version: owner.version,
    });
    expect(systemRole.body.code).toBe('SYSTEM_ROLE_IMMUTABLE');
  });

  it('drops organization access immediately when a membership is deactivated', async () => {
    const member = await createMember(ownerA, 'leaver@test.local', 'accountant');
    const s = new ApiSession(t.app);
    await s.login('leaver@test.local', 'member-password-123');
    expect((await s.get('/accounts')).status).toBe(200);
    expect(
      (await ownerA.patch(`/users/${member.id}`, { membershipStatus: 'INACTIVE' })).status,
    ).toBe(200);
    const after = await s.get<Json>('/accounts');
    expect(after.status).toBe(403);
    expect(after.body.code).toBe('ORGANIZATION_CONTEXT_REQUIRED');
    expect((await s.get<Json>('/auth/me')).body.activeOrganization).toBeNull();
  });

  it('creates roles with validated permissions and audits role changes', async () => {
    const bad = await ownerA.post<Json>('/roles', {
      code: 'bogus',
      name: 'Bogus',
      permissions: ['journal.fly'],
    });
    expect(bad.status).toBe(422);
    expect(bad.body.code).toBe('UNKNOWN_PERMISSION');
    const created = await ownerA.post<Json>('/roles', {
      code: 'floor_staff',
      name: 'Floor staff',
      permissions: ['organization.read'],
    });
    expect(created.status).toBe(201);
    const dup = await ownerA.post<Json>('/roles', {
      code: 'floor_staff',
      name: 'Floor staff 2',
      permissions: [],
    });
    expect(dup.status).toBe(409);
    const updated = await ownerA.patch<Json>(`/roles/${created.body.id}`, {
      permissions: ['organization.read', 'journal.read'],
      version: 1,
    });
    expect(updated.body.permissions).toEqual(['journal.read', 'organization.read']);
    const stale = await ownerA.patch<Json>(`/roles/${created.body.id}`, { name: 'x', version: 1 });
    expect(stale.body.code).toBe('STALE_VERSION');
    const audit = await ownerA.get<Json>(
      `/audit-events?entityType=role&entityId=${created.body.id}`,
    );
    expect(audit.body.items.map((e: Json) => e.action)).toEqual(['role.updated', 'role.created']);
    expect(audit.body.items[0].actor.displayName).toBe('ORGA Owner');
  });
});

describe('organization structure', () => {
  it('manages branches, warehouses and registers with tenant-safe links', async () => {
    const branch = await ownerA.post<Json>('/branches', { code: 'NORTH', name: 'North branch' });
    expect(branch.status).toBe(201);
    expect((await ownerA.post<Json>('/branches', { code: 'NORTH', name: 'Again' })).body.code).toBe(
      'DUPLICATE_CODE',
    );
    const wh = await ownerA.post<Json>('/warehouses', {
      branchId: branch.body.id,
      code: 'N-WH',
      name: 'North store',
    });
    expect(wh.status).toBe(201);
    const crossBranch = await ownerA.post<Json>('/registers', {
      branchId: orgA.branchId,
      warehouseId: wh.body.id,
      code: 'BAD-REG',
      name: 'Bad',
    });
    expect(crossBranch.status).toBe(422);
    expect(crossBranch.body.code).toBe('WAREHOUSE_NOT_IN_BRANCH');
    const foreignBranch = await ownerA.post<Json>('/warehouses', {
      branchId: orgB.branchId,
      code: 'X',
      name: 'X',
    });
    expect(foreignBranch.body.code).toBe('BRANCH_NOT_FOUND');
    const reg = await ownerA.post<Json>('/registers', {
      branchId: branch.body.id,
      warehouseId: wh.body.id,
      code: 'N-POS1',
      name: 'North 1',
    });
    expect(reg.status).toBe(201);
    const list = await ownerA.get<Json>(`/registers?branchId=${branch.body.id}`);
    expect(list.body.items.map((r: Json) => r.code)).toEqual(['N-POS1']);
    const deactivated = await ownerA.patch<Json>(`/branches/${branch.body.id}`, {
      status: 'INACTIVE',
      version: 1,
    });
    expect(deactivated.body).toMatchObject({ status: 'INACTIVE', version: 2 });
  });

  it('updates organization settings with validation', async () => {
    const org = (await ownerA.get<Json>('/organization')).body;
    expect(org).toMatchObject({
      code: 'ORGA',
      baseCurrency: 'PKR',
      settings: { currencyMinorUnits: 2 },
    });
    const badTz = await ownerA.patch<Json>('/organization', {
      timezone: 'Mars/Olympus',
      version: org.version,
    });
    expect(badTz.body.code).toBe('INVALID_TIMEZONE');
    const ok = await ownerA.patch<Json>('/organization', {
      name: 'ORGA Retail Ltd',
      settings: { locale: 'ur' },
      version: org.version,
    });
    expect(ok.body).toMatchObject({
      name: 'ORGA Retail Ltd',
      settings: { locale: 'ur' },
      version: org.version + 1,
    });
  });
});
