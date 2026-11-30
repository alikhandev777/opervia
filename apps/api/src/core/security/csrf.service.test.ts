import type { FastifyReply, FastifyRequest } from 'fastify';
import { describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../config/app-config.ts';
import { CsrfService } from './csrf.service.ts';

describe('production CSRF origin policy', () => {
  it('accepts the configured origin but rejects a forged Host match', () => {
    const service = new CsrfService(
      loadConfig({
        NODE_ENV: 'production',
        DATABASE_URL: 'postgres://fixture@localhost/fixture',
        CSRF_SECRET: 'synthetic-test-secret-32-characters-long',
        TRUSTED_ORIGINS: 'https://erp.test',
      }),
    );
    const reply = { setCookie: vi.fn() } as unknown as FastifyReply;
    const token = service.issue(reply, 'fixture-session');
    const request = (origin: string, host: string) =>
      ({
        headers: { origin, host, 'x-csrf-token': token },
        cookies: { [service.cookieName]: token },
      }) as unknown as FastifyRequest;
    expect(() =>
      service.verify(request('https://erp.test', 'erp.test'), 'fixture-session'),
    ).not.toThrow();
    expect(() =>
      service.verify(request('https://evil.test', 'evil.test'), 'fixture-session'),
    ).toThrow();
    expect(() =>
      service.verify(request('http://erp.test', 'erp.test'), 'fixture-session'),
    ).toThrow();
  });
});
