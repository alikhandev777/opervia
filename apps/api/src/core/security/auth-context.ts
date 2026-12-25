import { createParamDecorator, type ExecutionContext } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { AppError } from '../errors/app-error.ts';

/** Server-derived identity and scope of a request. Never built from client-supplied ids. */
export interface AuthContext {
  sessionId: string;
  userId: string;
  /** Active organization, verified against an ACTIVE membership; null when none is selected. */
  organizationId: string | null;
  branchId: string | null;
  permissions: ReadonlySet<string>;
  sessionExpiresAt: Date;
  /** Request correlation id (audit). */
  requestId?: string;
  /** May use platform-scoped operations (never true on an impersonation session). */
  platformAdmin?: boolean;
  /** Set on read-only impersonation sessions: the platform administrator viewing as userId. */
  impersonatorUserId?: string | null;
}

/** AuthContext of an organization-scoped operation (organizationId guaranteed by SecurityGuard). */
export interface OrgAuthContext extends AuthContext {
  organizationId: string;
}

declare module 'fastify' {
  interface FastifyRequest {
    auth?: AuthContext | null;
  }
}

export interface SessionClientInfo {
  ipAddress: string;
  userAgent: string | null;
}

/** Port implemented by the auth module; core never imports feature modules. */
export interface SessionAuthenticator {
  authenticate(token: string): Promise<AuthContext | null>;
}
export const SESSION_AUTHENTICATOR = Symbol('SESSION_AUTHENTICATOR');

export function sessionCookieName(cookieSecure: boolean): string {
  return cookieSecure ? '__Host-erp_session' : 'erp_session';
}

/** Injects the authenticated context (organization-scoped operations get OrgAuthContext). */
export const CurrentAuth = createParamDecorator((_data: unknown, ctx: ExecutionContext) => {
  const request = ctx.switchToHttp().getRequest<FastifyRequest>();
  if (!request.auth) throw new AppError(401, 'UNAUTHENTICATED', 'Authentication required');
  return request.auth;
});

export function clientInfo(request: FastifyRequest): SessionClientInfo {
  const userAgent = request.headers['user-agent'];
  return {
    ipAddress: request.ip,
    userAgent: typeof userAgent === 'string' ? userAgent.slice(0, 300) : null,
  };
}
