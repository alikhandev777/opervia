import { randomUUID } from 'node:crypto';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import type { InjectOptions } from 'fastify';
import {
  type ProvisionedTenant,
  TenantProvisioningService,
} from '../../src/modules/organization/public.ts';

const API = '/api/v1';
const SAFE = new Set(['GET', 'HEAD']);

export interface ApiResponse<T = unknown> {
  status: number;
  body: T;
  headers: Record<string, unknown>;
}

/**
 * Browser-like API client over Fastify inject: keeps cookies, fetches a CSRF token before
 * state-changing requests and drops it whenever the session changes (as the web client does).
 */
export class ApiSession {
  private cookies = new Map<string, string>();
  private csrf: string | null = null;

  constructor(private readonly app: NestFastifyApplication) {}

  private cookieHeader(): string {
    return [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
  }

  private absorb(res: Awaited<ReturnType<NestFastifyApplication['inject']>>) {
    for (const c of res.cookies as {
      name: string;
      value: string;
      maxAge?: number;
      expires?: Date;
    }[]) {
      const expired =
        c.value === '' || c.maxAge === 0 || (c.expires && c.expires.getTime() < Date.now());
      if (expired) this.cookies.delete(c.name);
      else this.cookies.set(c.name, c.value);
    }
  }

  async refreshCsrf(): Promise<string> {
    const res = await this.app.inject({
      method: 'GET',
      url: `${API}/auth/csrf`,
      headers: { cookie: this.cookieHeader() },
    });
    this.absorb(res);
    this.csrf = (res.json() as { token: string }).token;
    return this.csrf;
  }

  /** Current CSRF token (e.g. to replay a stale one deliberately). */
  get csrfToken(): string | null {
    return this.csrf;
  }

  get sessionCookie(): string | undefined {
    return this.cookies.get('erp_session');
  }

  setCookie(name: string, value: string) {
    this.cookies.set(name, value);
  }

  async request<T = unknown>(
    method: InjectOptions['method'],
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ): Promise<ApiResponse<T>> {
    const unsafe = !SAFE.has(String(method));
    if (unsafe && !this.csrf) await this.refreshCsrf();
    const res = await this.app.inject({
      method,
      url: `${API}${path}`,
      headers: {
        cookie: this.cookieHeader(),
        ...(unsafe ? { 'x-csrf-token': this.csrf as string } : {}),
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...headers,
      },
      ...(body !== undefined ? { payload: JSON.stringify(body) } : {}),
    });
    this.absorb(res);
    const text = res.body;
    return {
      status: res.statusCode,
      body: (text ? JSON.parse(text) : undefined) as T,
      headers: res.headers,
    };
  }

  /** GET returning the raw body (non-JSON responses such as CSV exports). */
  async text(path: string) {
    const res = await this.app.inject({
      method: 'GET',
      url: `${API}${path}`,
      headers: { cookie: this.cookieHeader() },
    });
    this.absorb(res);
    return { status: res.statusCode, body: res.body, headers: res.headers };
  }

  get<T = unknown>(path: string, headers?: Record<string, string>) {
    return this.request<T>('GET', path, undefined, headers);
  }
  post<T = unknown>(path: string, body: unknown = {}, headers?: Record<string, string>) {
    return this.request<T>('POST', path, body, headers);
  }
  patch<T = unknown>(path: string, body: unknown, headers?: Record<string, string>) {
    return this.request<T>('PATCH', path, body, headers);
  }
  put<T = unknown>(path: string, body: unknown, headers?: Record<string, string>) {
    return this.request<T>('PUT', path, body, headers);
  }

  async login(email: string, password: string): Promise<ApiResponse<Record<string, any>>> {
    this.csrf = null;
    const res = await this.post<Record<string, any>>('/auth/login', { email, password });
    this.csrf = null; // the session changed: CSRF tokens are session-bound
    return res;
  }

  async logout() {
    const res = await this.request('POST', '/auth/logout');
    this.csrf = null;
    return res;
  }
}

export const OWNER_PASSWORD = 'correct-horse-battery-staple';

export interface Tenant extends ProvisionedTenant {
  code: string;
  ownerEmail: string;
}

/** Provisions a complete organization through the real provisioning use case. */
export async function provisionTenant(
  app: NestFastifyApplication,
  code: string,
  fiscalYear = '2026',
): Promise<Tenant> {
  const service = app.get(TenantProvisioningService, { strict: false });
  const ownerEmail = `owner-${code.toLowerCase()}-${randomUUID().slice(0, 8)}@test.local`;
  const result = await service.provision({
    code,
    name: `${code} Retail`,
    baseCurrency: 'PKR',
    timezone: 'Asia/Karachi',
    fiscalYear: { code: 'FY' + fiscalYear, startDate: fiscalYear + '-01-01' },
    owner: { email: ownerEmail, displayName: `${code} Owner`, password: OWNER_PASSWORD },
  });
  if (!result.created) throw new Error(`Test tenant ${code} already exists`);
  return { ...result, code, ownerEmail };
}

export async function ownerSession(
  app: NestFastifyApplication,
  tenant: Tenant,
): Promise<ApiSession> {
  const session = new ApiSession(app);
  const res = await session.login(tenant.ownerEmail, OWNER_PASSWORD);
  if (res.status !== 200)
    throw new Error(`login failed: ${res.status} ${JSON.stringify(res.body)}`);
  return session;
}

export const idem = () => ({ 'idempotency-key': `test-${randomUUID()}` });
