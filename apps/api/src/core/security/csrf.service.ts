import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { APP_CONFIG, type AppConfig } from '../config/app-config.ts';
import { AppError } from '../errors/app-error.ts';

export const CSRF_HEADER = 'X-CSRF-Token';
const ANONYMOUS = 'anonymous';

/**
 * Signed double-submit CSRF protection (spec §6). The token is `nonce.hmac(nonce, binding)` where
 * the binding is the current session id (or "anonymous" before login), so a token never survives
 * login, logout or session rotation. It is set as an HttpOnly SameSite=Strict cookie and must be
 * echoed in the X-CSRF-Token header. Origin and Sec-Fetch-Site are checked as defence in depth.
 */
@Injectable()
export class CsrfService {
  readonly cookieName: string;

  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {
    // __Host- prefix requires Secure; local http development uses an unprefixed name.
    this.cookieName = config.cookieSecure ? '__Host-erp_csrf' : 'erp_csrf';
  }

  private sign(nonce: string, binding: string): string {
    return createHmac('sha256', this.config.csrfSecret)
      .update(`csrf:${binding}:${nonce}`)
      .digest('base64url');
  }

  issue(reply: FastifyReply, sessionId: string | null): string {
    const nonce = randomBytes(32).toString('base64url');
    const token = `${nonce}.${this.sign(nonce, sessionId ?? ANONYMOUS)}`;
    void reply.setCookie(this.cookieName, token, {
      httpOnly: true,
      sameSite: 'strict',
      secure: this.config.cookieSecure,
      path: '/',
      maxAge: 60 * 60 * 12,
    });
    return token;
  }

  private isTrustedOrigin(origin: string, request: FastifyRequest): boolean {
    if (this.config.trustedOrigins.includes(origin)) return true;
    if (this.config.env === 'production') return false;
    try {
      const originUrl = new URL(origin);
      const hostHeader = request.headers.host;
      if (!hostHeader) return false;
      // Parse the Host header with the origin's scheme so default ports compare equal
      // (`Origin: http://shop` vs `Host: shop:80`).
      return originUrl.host === new URL(`${originUrl.protocol}//${hostHeader}`).host;
    } catch {
      return false;
    }
  }

  verify(request: FastifyRequest, sessionId: string | null): void {
    const fail = (detail: string) => new AppError(403, 'CSRF_INVALID', 'Forbidden', detail);
    if (request.headers['sec-fetch-site'] === 'cross-site') {
      throw fail('Cross-site request rejected.');
    }
    const origin = request.headers.origin;
    if (origin !== undefined && !this.isTrustedOrigin(origin, request)) {
      throw fail('Untrusted request origin.');
    }

    const header = request.headers[CSRF_HEADER.toLowerCase()];
    const cookie = request.cookies[this.cookieName];
    if (typeof header !== 'string' || !cookie) throw fail('Missing CSRF token.');
    const a = Buffer.from(header);
    const b = Buffer.from(cookie);
    if (a.length !== b.length || !timingSafeEqual(a, b)) throw fail('CSRF token mismatch.');
    const [nonce, signature, extra] = cookie.split('.');
    if (!nonce || !signature || extra !== undefined) throw fail('Malformed CSRF token.');
    const expected = Buffer.from(this.sign(nonce, sessionId ?? ANONYMOUS));
    const actual = Buffer.from(signature);
    if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
      throw fail('Invalid CSRF token for this session.');
    }
  }
}
