import { createHash, randomBytes } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { UnitOfWork } from '../../../core/db/unit-of-work.ts';
import type { AuthContext, SessionAuthenticator } from '../../../core/security/auth-context.ts';
import {
  TENANT_ENTITLEMENTS,
  type TenantEntitlements,
} from '../../../core/tenancy/tenant-entitlements.ts';
import { OrganizationRepository } from '../../organization/public.ts';
import { RolesRepository } from '../../roles/public.ts';
import { SessionsRepository } from '../infrastructure/sessions.repository.ts';

export const SESSION_IDLE_MS = 2 * 60 * 60 * 1000;
export const SESSION_ABSOLUTE_MS = 12 * 60 * 60 * 1000;
const TOUCH_INTERVAL_MS = 60 * 1000;

export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');
export const newSessionToken = () => randomBytes(32).toString('base64url');

/**
 * Resolves an opaque session token into an AuthContext on every request (spec §6). The active
 * organization/branch stored on the session is re-verified each time: an inactive membership,
 * organization or branch silently drops the scope, so revocation of access is immediate.
 */
@Injectable()
export class SessionService implements SessionAuthenticator {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly sessions: SessionsRepository,
    private readonly roles: RolesRepository,
    private readonly organizations: OrganizationRepository,
    @Inject(TENANT_ENTITLEMENTS) private readonly entitlements: TenantEntitlements,
  ) {}

  async authenticate(token: string): Promise<AuthContext | null> {
    if (token.length < 20 || token.length > 200) return null;
    const db = this.uow.db;
    const row = await this.sessions.findActiveByHash(db, hashToken(token));
    if (!row) return null;
    const { session } = row;
    const now = Date.now();
    if (
      row.userStatus !== 'ACTIVE' ||
      session.idleExpiresAt.getTime() <= now ||
      session.absoluteExpiresAt.getTime() <= now
    ) {
      return null;
    }
    // An impersonation session ends as soon as its administrator loses platform access.
    const impersonatorUserId = session.impersonatorUserId ?? null;
    if (impersonatorUserId && !(await this.entitlements.isPlatformAdmin(db, impersonatorUserId))) {
      return null;
    }
    const scope = await this.verifiedScope(
      session.userId,
      session.activeOrgId,
      session.activeBranchId,
    );
    if (now - session.lastSeenAt.getTime() > TOUCH_INTERVAL_MS) {
      const idle = new Date(Math.min(now + SESSION_IDLE_MS, session.absoluteExpiresAt.getTime()));
      await this.sessions.touch(db, session.id, idle);
    }
    return {
      sessionId: session.id,
      userId: session.userId,
      organizationId: scope.organizationId,
      branchId: scope.branchId,
      permissions: new Set(scope.permissions),
      sessionExpiresAt: session.absoluteExpiresAt,
      platformAdmin:
        !impersonatorUserId && (await this.entitlements.isPlatformAdmin(db, session.userId)),
      impersonatorUserId,
    };
  }

  /** Membership/org/branch checks + effective permissions for a candidate scope. */
  async verifiedScope(userId: string, orgId: string | null, branchId: string | null) {
    const db = this.uow.db;
    if (
      !orgId ||
      !(await this.organizations.hasActiveMember(db, orgId, userId)) ||
      !(await this.entitlements.tenantAccessActive(db, orgId))
    ) {
      return { organizationId: null, branchId: null, permissions: [] as string[] };
    }
    let activeBranch: string | null = null;
    if (branchId) {
      const branches = await this.organizations.activeBranches(db, [orgId], userId);
      activeBranch = branches.some((b) => b.id === branchId) ? branchId : null;
    }
    const granted = await this.roles.effectivePermissions(db, orgId, userId, activeBranch);
    // Modules outside the tenant's subscription plan are removed from the effective permissions.
    const disabled = await this.entitlements.disabledPermissions(db, orgId);
    const permissions = disabled.size ? granted.filter((code) => !disabled.has(code)) : granted;
    return { organizationId: orgId, branchId: activeBranch, permissions };
  }
}
