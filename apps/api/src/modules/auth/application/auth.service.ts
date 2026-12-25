import { Inject, Injectable } from '@nestjs/common';
import type { SessionInfo } from '@erp/contracts';
import type { FastifyReply } from 'fastify';
import { APP_CONFIG, type AppConfig } from '../../../core/config/app-config.ts';
import { UnitOfWork } from '../../../core/db/unit-of-work.ts';
import { AppError } from '../../../core/errors/app-error.ts';
import { AuditService } from '../../../core/platform/audit.service.ts';
import {
  type AuthContext,
  type SessionClientInfo,
  sessionCookieName,
} from '../../../core/security/auth-context.ts';
import { dummyPasswordHash, verifyPassword } from '../../../core/security/password.ts';
import {
  TENANT_ENTITLEMENTS,
  type TenantEntitlements,
} from '../../../core/tenancy/tenant-entitlements.ts';
import { OrganizationRepository } from '../../organization/public.ts';
import { normalizeEmail, UsersRepository } from '../../users/public.ts';
import { SessionsRepository } from '../infrastructure/sessions.repository.ts';
import {
  hashToken,
  newSessionToken,
  SESSION_ABSOLUTE_MS,
  SESSION_IDLE_MS,
  SessionService,
} from './session.service.ts';

const THROTTLE_WINDOW_MINUTES = 15;
const MAX_FAILURES_PER_EMAIL = 5;
const MAX_FAILURES_PER_IP = 50;

@Injectable()
export class AuthService {
  private readonly cookieName: string;

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly uow: UnitOfWork,
    private readonly sessions: SessionsRepository,
    private readonly sessionService: SessionService,
    private readonly users: UsersRepository,
    private readonly organizations: OrganizationRepository,
    private readonly audit: AuditService,
    @Inject(TENANT_ENTITLEMENTS) private readonly entitlements: TenantEntitlements,
  ) {
    this.cookieName = sessionCookieName(config.cookieSecure);
  }

  setCookie(reply: FastifyReply, token: string) {
    void reply.setCookie(this.cookieName, token, {
      httpOnly: true,
      sameSite: 'lax',
      secure: this.config.cookieSecure,
      path: '/',
      maxAge: Math.floor(SESSION_ABSOLUTE_MS / 1000),
    });
  }

  clearCookie(reply: FastifyReply) {
    void reply.clearCookie(this.cookieName, {
      path: '/',
      httpOnly: true,
      sameSite: 'lax',
      secure: this.config.cookieSecure,
    });
  }

  async login(
    email: string,
    password: string,
    client: SessionClientInfo,
    reply: FastifyReply,
    current: AuthContext | null,
  ): Promise<SessionInfo> {
    const db = this.uow.db;
    const emailKey = normalizeEmail(email);
    const [emailFailures, ipFailures] = await Promise.all([
      this.sessions.recentFailures(db, 'email', emailKey, THROTTLE_WINDOW_MINUTES),
      this.sessions.recentFailures(db, 'ip', client.ipAddress, THROTTLE_WINDOW_MINUTES),
    ]);
    if (emailFailures >= MAX_FAILURES_PER_EMAIL || ipFailures >= MAX_FAILURES_PER_IP) {
      void reply.header('retry-after', String(THROTTLE_WINDOW_MINUTES * 60));
      throw new AppError(
        429,
        'LOGIN_THROTTLED',
        'Too many requests',
        'Too many failed sign-in attempts. Try again later.',
      );
    }

    const user = await this.users.findByEmail(db, email);
    // Always run Argon2 so response time does not reveal whether the email exists.
    const valid = user
      ? await verifyPassword(password, user.passwordHash)
      : (await verifyPassword(password, await dummyPasswordHash()), false);

    if (!user || !valid || user.status !== 'ACTIVE') {
      await this.uow.run(async (tx) => {
        await this.sessions.recordAttempt(tx, emailKey, client.ipAddress, false);
        await this.audit.record(tx, {
          orgId: null,
          actorUserId: user?.id ?? null,
          action: 'auth.login_failed',
          entityType: 'session',
          metadata: {
            reason: !user
              ? 'unknown_user'
              : user.status !== 'ACTIVE'
                ? 'user_disabled'
                : 'bad_password',
          },
        });
      });
      throw new AppError(
        401,
        'INVALID_CREDENTIALS',
        'Authentication required',
        'Email or password is incorrect.',
      );
    }

    const orgIds = await this.users.activeMembershipOrgIds(db, user.id);
    const orgs = await this.organizations.orgSummaries(db, orgIds);
    const token = newSessionToken();
    const now = Date.now();
    const session = await this.uow.run(async (tx) => {
      if (current) await this.sessions.revoke(tx, current.sessionId, 'rotated_on_login');
      const created = await this.sessions.insert(tx, {
        tokenHash: hashToken(token),
        userId: user.id,
        activeOrgId: orgs[0]?.id ?? null,
        idleExpiresAt: new Date(now + SESSION_IDLE_MS),
        absoluteExpiresAt: new Date(now + SESSION_ABSOLUTE_MS),
        ipAddress: client.ipAddress,
        userAgent: client.userAgent,
      });
      await this.sessions.recordAttempt(tx, emailKey, client.ipAddress, true);
      await this.users.touchLastLogin(tx, user.id);
      await this.audit.record(tx, {
        orgId: created.activeOrgId,
        actorUserId: user.id,
        action: 'auth.login',
        entityType: 'session',
        entityId: created.id,
        metadata: { userAgent: client.userAgent },
      });
      return created;
    });
    this.setCookie(reply, token);
    const scope = await this.sessionService.verifiedScope(user.id, session.activeOrgId, null);
    return this.sessionInfo({
      sessionId: session.id,
      userId: user.id,
      organizationId: scope.organizationId,
      branchId: scope.branchId,
      permissions: new Set(scope.permissions),
      sessionExpiresAt: session.absoluteExpiresAt,
      platformAdmin: await this.entitlements.isPlatformAdmin(db, user.id),
      impersonatorUserId: null,
    });
  }

  async logout(auth: AuthContext, reply: FastifyReply): Promise<void> {
    await this.uow.run(async (tx) => {
      await this.sessions.revoke(tx, auth.sessionId, 'logout');
      await this.audit.record(tx, {
        orgId: auth.organizationId,
        actorUserId: auth.userId,
        action: 'auth.logout',
        entityType: 'session',
        entityId: auth.sessionId,
      });
    });
    this.clearCookie(reply);
  }

  async switchContext(
    auth: AuthContext,
    organizationId: string,
    branchId: string | null,
  ): Promise<SessionInfo> {
    // An impersonation session stays inside the tenant it was opened for (branches may change).
    if (auth.impersonatorUserId && organizationId !== auth.organizationId) {
      throw new AppError(
        403,
        'IMPERSONATION_SCOPE',
        'Forbidden',
        'An impersonation session cannot switch to another organization.',
      );
    }
    const scope = await this.sessionService.verifiedScope(auth.userId, organizationId, branchId);
    if (scope.organizationId !== organizationId) {
      throw new AppError(
        403,
        'ORGANIZATION_ACCESS_DENIED',
        'Forbidden',
        'You are not an active member of this organization.',
      );
    }
    if (branchId && scope.branchId !== branchId) {
      throw AppError.unprocessable(
        'BRANCH_NOT_FOUND',
        'The branch does not exist or is inactive in this organization.',
      );
    }
    await this.uow.run(async (tx) => {
      await this.sessions.setContext(tx, auth.sessionId, organizationId, branchId);
      await this.audit.record(tx, {
        orgId: organizationId,
        branchId,
        actorUserId: auth.userId,
        action: 'auth.context_switched',
        entityType: 'session',
        entityId: auth.sessionId,
      });
    });
    return this.sessionInfo({
      ...auth,
      organizationId,
      branchId,
      permissions: new Set(scope.permissions),
    });
  }

  async sessionInfo(auth: AuthContext): Promise<SessionInfo> {
    const db = this.uow.db;
    const user = await this.users.findById(db, auth.userId);
    if (!user) throw new AppError(401, 'UNAUTHENTICATED', 'Authentication required');
    const orgIds = await this.users.activeMembershipOrgIds(db, auth.userId);
    const orgs = await this.organizations.orgSummaries(db, orgIds);
    const branches = await this.organizations.activeBranches(
      db,
      orgs.map((o) => o.id),
      auth.userId,
    );
    const memberships = orgs
      .filter((o) => !auth.impersonatorUserId || o.id === auth.organizationId)
      .map((organization) => ({
        organization,
        branches: branches
          .filter((b) => b.orgId === organization.id)
          .map(({ orgId: _o, ...b }) => b),
      }));
    const activeOrganization = orgs.find((o) => o.id === auth.organizationId) ?? null;
    const activeBranch =
      memberships
        .find((m) => m.organization.id === auth.organizationId)
        ?.branches.find((b) => b.id === auth.branchId) ?? null;
    return {
      user: { id: user.id, email: user.email, displayName: user.displayName },
      activeOrganization,
      activeBranch,
      memberships,
      permissions: [...auth.permissions].sort(),
      sessionExpiresAt: auth.sessionExpiresAt.toISOString(),
      platformAdmin: auth.platformAdmin === true && !auth.impersonatorUserId,
      impersonation: auth.impersonatorUserId
        ? await this.impersonationInfo(auth.sessionId, auth.impersonatorUserId)
        : null,
    };
  }

  private async impersonationInfo(sessionId: string, impersonatorUserId: string) {
    const db = this.uow.db;
    const [session, impersonator] = await Promise.all([
      this.sessions.findById(db, sessionId),
      this.users.findById(db, impersonatorUserId),
    ]);
    if (!session || !impersonator) {
      throw new AppError(401, 'UNAUTHENTICATED', 'Authentication required');
    }
    return {
      impersonator: {
        id: impersonator.id,
        email: impersonator.email,
        displayName: impersonator.displayName,
      },
      reason: session.impersonationReason ?? '',
      expiresAt: session.absoluteExpiresAt.toISOString(),
    };
  }
}
