import { type CanActivate, type ExecutionContext, Inject, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { operationMap, type OperationId } from '@erp/contracts/operation-map';
import type { FastifyRequest } from 'fastify';
import { APP_CONFIG, type AppConfig } from '../config/app-config.ts';
import { OPERATION_ID_METADATA } from '../contract/contract-route.decorator.ts';
import { AppError } from '../errors/app-error.ts';
import {
  SESSION_AUTHENTICATOR,
  sessionCookieName,
  type SessionAuthenticator,
} from './auth-context.ts';
import { CsrfService } from './csrf.service.ts';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * The single request security gate, driven entirely by the contract (operation map):
 *  1. resolves the session cookie into a server-side AuthContext (if present and valid);
 *  2. enforces CSRF (token bound to that session) on operations declaring `csrfToken`;
 *  3. requires a session for `sessionCookie` operations (401);
 *  4. requires an active organization for organization-scoped operations (403) and checks the
 *     optional X-Organization-Id / X-Branch-Id hints against it (403 SCOPE_MISMATCH);
 *  5. requires every permission listed in `x-erp-permissions` (403 PERMISSION_DENIED).
 * Unbound state-changing requests fail closed.
 */
@Injectable()
export class SecurityGuard implements CanActivate {
  private readonly cookieName: string;

  constructor(
    private readonly reflector: Reflector,
    private readonly csrf: CsrfService,
    @Inject(SESSION_AUTHENTICATOR) private readonly sessions: SessionAuthenticator,
    @Inject(APP_CONFIG) config: AppConfig,
  ) {
    this.cookieName = sessionCookieName(config.cookieSecure);
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<FastifyRequest>();
    const operationId = this.reflector.get<OperationId | undefined>(
      OPERATION_ID_METADATA,
      context.getHandler(),
    );
    if (!operationId) {
      if (!SAFE_METHODS.has(request.method)) {
        throw new AppError(
          403,
          'CSRF_INVALID',
          'Forbidden',
          'State-changing request is not contract-bound.',
        );
      }
      return true;
    }
    const op = operationMap[operationId];

    const token = request.cookies[this.cookieName];
    const resolved = token ? await this.sessions.authenticate(token) : null;
    request.auth = resolved ? { ...resolved, requestId: String(request.id) } : null;
    const auth = request.auth;

    if (op.requiresCsrf) this.csrf.verify(request, auth?.sessionId ?? null);
    // Impersonation is read-only: only operations the contract marks as allowed may change state.
    if (auth?.impersonatorUserId && op.requiresCsrf && !op.allowDuringImpersonation) {
      throw new AppError(
        403,
        'IMPERSONATION_READ_ONLY',
        'Forbidden',
        'Changes are not allowed while viewing a workspace as another user. End the impersonation first.',
      );
    }
    if (!op.requiresSession) return true;
    if (!auth) throw new AppError(401, 'UNAUTHENTICATED', 'Authentication required');
    if (op.scope === 'platform') {
      if (auth.platformAdmin !== true) {
        throw new AppError(
          403,
          'PLATFORM_ADMIN_REQUIRED',
          'Forbidden',
          'This operation is restricted to platform administrators.',
        );
      }
      return true;
    }
    if (op.scope !== 'organization') return true;

    if (!auth.organizationId) {
      throw new AppError(
        403,
        'ORGANIZATION_CONTEXT_REQUIRED',
        'Forbidden',
        'Select an organization (PUT /auth/session/context) before using this operation.',
      );
    }
    const orgHint = request.headers['x-organization-id'];
    if (orgHint !== undefined && orgHint !== auth.organizationId) {
      throw new AppError(
        403,
        'SCOPE_MISMATCH',
        'Forbidden',
        'X-Organization-Id does not match the active organization.',
      );
    }
    const branchHint = request.headers['x-branch-id'];
    if (branchHint !== undefined && branchHint !== (auth.branchId ?? '')) {
      throw new AppError(
        403,
        'SCOPE_MISMATCH',
        'Forbidden',
        'X-Branch-Id does not match the active branch.',
      );
    }
    const missing = (op.permissions as readonly string[]).filter((p) => !auth.permissions.has(p));
    if (missing.length) {
      throw new AppError(
        403,
        'PERMISSION_DENIED',
        'Forbidden',
        `Missing permission: ${missing.join(', ')}`,
      );
    }
    return true;
  }
}
