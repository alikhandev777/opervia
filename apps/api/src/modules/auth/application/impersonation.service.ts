import { Inject, Injectable } from '@nestjs/common';
import type { SessionInfo } from '@erp/contracts';
import type { FastifyReply } from 'fastify';
import { UnitOfWork } from '../../../core/db/unit-of-work.ts';
import { AppError } from '../../../core/errors/app-error.ts';
import { AuditService } from '../../../core/platform/audit.service.ts';
import type { AuthContext, SessionClientInfo } from '../../../core/security/auth-context.ts';
import {
  TENANT_ENTITLEMENTS,
  type TenantEntitlements,
} from '../../../core/tenancy/tenant-entitlements.ts';
import { UsersRepository } from '../../users/public.ts';
import { SessionsRepository } from '../infrastructure/sessions.repository.ts';
import { AuthService } from './auth.service.ts';
import { hashToken, newSessionToken, SESSION_IDLE_MS, SessionService } from './session.service.ts';

/** Longest impersonation session; never beyond the administrator's own session. */
export const IMPERSONATION_MS = 60 * 60 * 1000;

/**
 * Read-only impersonation sessions (owner amendment, docs/DECISIONS.md). Starting one revokes the
 * administrator's session and issues a session of the target member that records the
 * administrator; SecurityGuard refuses state changes on it. Ending it issues a fresh administrator
 * session capped at the original absolute expiry. Callers validate the tenant and member first.
 */
@Injectable()
export class ImpersonationService {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly sessions: SessionsRepository,
    private readonly sessionService: SessionService,
    private readonly auth: AuthService,
    private readonly users: UsersRepository,
    private readonly audit: AuditService,
    @Inject(TENANT_ENTITLEMENTS) private readonly entitlements: TenantEntitlements,
  ) {}

  async start(
    admin: AuthContext,
    target: { orgId: string; userId: string },
    reason: string,
    client: SessionClientInfo,
    reply: FastifyReply,
  ): Promise<SessionInfo> {
    if (admin.impersonatorUserId || admin.platformAdmin !== true) {
      throw new AppError(403, 'PLATFORM_ADMIN_REQUIRED', 'Forbidden', 'Platform access required.');
    }
    if (target.userId === admin.userId) {
      throw AppError.unprocessable(
        'CANNOT_IMPERSONATE_SELF',
        'Choose another member; you are signed in as this user already.',
      );
    }
    const now = Date.now();
    const absolute = new Date(Math.min(now + IMPERSONATION_MS, admin.sessionExpiresAt.getTime()));
    const idle = new Date(Math.min(now + SESSION_IDLE_MS, absolute.getTime()));
    const token = newSessionToken();
    const session = await this.uow.run(async (tx) => {
      await this.sessions.revoke(tx, admin.sessionId, 'impersonation_started');
      const created = await this.sessions.insert(tx, {
        tokenHash: hashToken(token),
        userId: target.userId,
        activeOrgId: target.orgId,
        idleExpiresAt: idle,
        absoluteExpiresAt: absolute,
        ipAddress: client.ipAddress,
        userAgent: client.userAgent,
        impersonatorUserId: admin.userId,
        impersonationReason: reason.trim(),
        restoreAbsoluteExpiresAt: admin.sessionExpiresAt,
      });
      await this.audit.record(tx, {
        orgId: target.orgId,
        actorUserId: admin.userId,
        action: 'platform.impersonation_started',
        entityType: 'session',
        entityId: created.id,
        reason: reason.trim(),
        correlationId: admin.requestId ?? null,
        metadata: { impersonatedUserId: target.userId, expiresAt: absolute.toISOString() },
      });
      return created;
    });
    this.auth.setCookie(reply, token);
    const scope = await this.sessionService.verifiedScope(target.userId, target.orgId, null);
    return this.auth.sessionInfo({
      sessionId: session.id,
      userId: target.userId,
      organizationId: scope.organizationId,
      branchId: scope.branchId,
      permissions: new Set(scope.permissions),
      sessionExpiresAt: absolute,
      platformAdmin: false,
      impersonatorUserId: admin.userId,
    });
  }

  async end(
    auth: AuthContext,
    client: SessionClientInfo,
    reply: FastifyReply,
  ): Promise<SessionInfo> {
    const adminId = auth.impersonatorUserId;
    if (!adminId) {
      throw AppError.unprocessable('NOT_IMPERSONATING', 'This session is not an impersonation.');
    }
    const db = this.uow.db;
    const current = await this.sessions.findById(db, auth.sessionId);
    const admin = await this.users.findById(db, adminId);
    const restoreUntil = current?.restoreAbsoluteExpiresAt ?? null;
    const now = Date.now();
    const canRestore =
      admin?.status === 'ACTIVE' &&
      restoreUntil !== null &&
      restoreUntil.getTime() > now &&
      (await this.entitlements.isPlatformAdmin(db, adminId));
    const token = newSessionToken();
    const restored = await this.uow.run(async (tx) => {
      await this.sessions.revoke(tx, auth.sessionId, 'impersonation_ended');
      await this.audit.record(tx, {
        orgId: current?.activeOrgId ?? auth.organizationId,
        actorUserId: adminId,
        action: 'platform.impersonation_ended',
        entityType: 'session',
        entityId: auth.sessionId,
        correlationId: auth.requestId ?? null,
        metadata: { impersonatedUserId: auth.userId },
      });
      if (!canRestore) return null;
      return this.sessions.insert(tx, {
        tokenHash: hashToken(token),
        userId: adminId,
        activeOrgId: null,
        idleExpiresAt: new Date(Math.min(now + SESSION_IDLE_MS, restoreUntil.getTime())),
        absoluteExpiresAt: restoreUntil,
        ipAddress: client.ipAddress,
        userAgent: client.userAgent,
      });
    });
    if (!restored) {
      this.auth.clearCookie(reply);
      throw new AppError(
        401,
        'UNAUTHENTICATED',
        'Authentication required',
        'Impersonation ended. Sign in again to continue.',
      );
    }
    this.auth.setCookie(reply, token);
    return this.auth.sessionInfo({
      sessionId: restored.id,
      userId: adminId,
      organizationId: null,
      branchId: null,
      permissions: new Set(),
      sessionExpiresAt: restored.absoluteExpiresAt,
      platformAdmin: true,
      impersonatorUserId: null,
    });
  }
}
