import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { contractInfo } from '@erp/contracts';
import * as z from '@erp/contracts/zod';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SystemStatusService } from '../src/modules/system/application/system-status.service.ts';
import { csrf, matchesComponent, startTestApp, type TestApp } from './helpers/test-app.ts';

const dbPackageDir = join(createRequire(import.meta.url).resolve('@erp/db'), '..', '..');
const MIGRATION_COUNT = (
  JSON.parse(readFileSync(join(dbPackageDir, 'migrations', 'meta', '_journal.json'), 'utf8')) as {
    entries: unknown[];
  }
).entries.length;

const PROBE_ID = '0192f3c4-8a6b-7cde-9f01-23456789abcd';
const probeUrl = (id = PROBE_ID, query = '') => `/api/v1/system/contract-probes/${id}${query}`;
const body = {
  amount: '10.125',
  quantity: '3',
  currency: 'PKR',
  businessDate: '2026-11-28',
  note: null,
};

function expectProblem(
  res: { statusCode: number; headers: Record<string, unknown>; json: () => unknown },
  status: number,
  code: string,
) {
  expect(res.statusCode).toBe(status);
  expect(String(res.headers['content-type'])).toContain('application/problem+json');
  const problem = res.json();
  expect(matchesComponent('ProblemDetails', problem).ok).toBe(true);
  expect(problem).toMatchObject({ status, code });
  return problem as { fieldErrors?: { field: string; code: string }[]; traceId: string };
}

describe('system feature against real PostgreSQL', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await startTestApp();
  });
  afterAll(async () => {
    await t?.close();
  });

  describe('getSystemStatus', () => {
    it('reports database connectivity and applied migrations', async () => {
      const res = await t.app.inject({ method: 'GET', url: '/api/v1/system/status' });
      expect(res.statusCode).toBe(200);
      const json = res.json();
      expect(matchesComponent('SystemStatus', json).ok).toBe(true);
      expect(json).toMatchObject({
        status: 'ok',
        apiVersion: contractInfo.version,
        database: { status: 'up', appliedMigrations: MIGRATION_COUNT },
      });
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.headers['x-request-id']).toBeTruthy();
    });

    it('sends security headers and no-store caching on API responses and errors', async () => {
      for (const url of ['/api/v1/system/status', '/api/v1/products', '/health/live']) {
        const res = await t.app.inject({ method: 'GET', url });
        expect(res.headers['x-content-type-options']).toBe('nosniff');
        expect(res.headers['x-frame-options']).toBe('DENY');
        expect(res.headers['referrer-policy']).toBe('no-referrer');
        expect(res.headers['content-security-policy']).toContain("default-src 'none'");
        expect(res.headers['cache-control']).toBe('no-store');
      }
    });

    it('propagates a well-formed incoming request id', async () => {
      const res = await t.app.inject({
        method: 'GET',
        url: '/api/v1/system/status',
        headers: { 'x-request-id': 'trace-abc-12345' },
      });
      expect(res.headers['x-request-id']).toBe('trace-abc-12345');
    });

    it('rejects query parameters on an operation that declares none', async () => {
      const res = await t.app.inject({ method: 'GET', url: '/api/v1/system/status?debug=1' });
      const problem = expectProblem(res, 400, 'VALIDATION_FAILED');
      expect(problem.fieldErrors).toEqual([
        { field: 'query.debug', code: 'unrecognized_key', message: 'Unknown query parameter' },
      ]);
    });
  });

  describe('health probes', () => {
    it('are live and ready', async () => {
      expect((await t.app.inject({ method: 'GET', url: '/health/live' })).json()).toEqual({
        status: 'ok',
      });
      const ready = await t.app.inject({ method: 'GET', url: '/health/ready' });
      expect(ready.statusCode).toBe(200);
    });
  });

  describe('CSRF transport', () => {
    it('issues an HttpOnly SameSite=Strict cookie with a matching token', async () => {
      const res = await t.app.inject({ method: 'GET', url: '/api/v1/auth/csrf' });
      expect(res.statusCode).toBe(200);
      expect(matchesComponent('CsrfToken', res.json()).ok).toBe(true);
      const cookie = res.cookies.find((c) => c.name === 'erp_csrf');
      expect(cookie).toMatchObject({ httpOnly: true, sameSite: 'Strict', path: '/' });
      expect(cookie?.value).toBe((res.json() as { token: string }).token);
    });

    it('rejects mutations without a token, with a mismatched token or a forged token', async () => {
      const { token, cookie } = await csrf(t.app);
      expectProblem(
        await t.app.inject({ method: 'POST', url: probeUrl(), payload: body }),
        403,
        'CSRF_INVALID',
      );
      expectProblem(
        await t.app.inject({
          method: 'POST',
          url: probeUrl(),
          payload: body,
          headers: { cookie, 'x-csrf-token': `${token}x` },
        }),
        403,
        'CSRF_INVALID',
      );
      const forged = 'a'.repeat(43) + '.' + 'b'.repeat(43);
      expectProblem(
        await t.app.inject({
          method: 'POST',
          url: probeUrl(),
          payload: body,
          headers: { cookie: `erp_csrf=${forged}`, 'x-csrf-token': forged },
        }),
        403,
        'CSRF_INVALID',
      );
    });

    it('rejects cross-site and untrusted-origin requests even with a valid token', async () => {
      const { token, cookie } = await csrf(t.app);
      const headers = { cookie, 'x-csrf-token': token };
      expectProblem(
        await t.app.inject({
          method: 'POST',
          url: probeUrl(),
          payload: body,
          headers: { ...headers, origin: 'https://evil.example' },
        }),
        403,
        'CSRF_INVALID',
      );
      expectProblem(
        await t.app.inject({
          method: 'POST',
          url: probeUrl(),
          payload: body,
          headers: { ...headers, 'sec-fetch-site': 'cross-site' },
        }),
        403,
        'CSRF_INVALID',
      );
    });
  });

  describe('submitContractProbe validation', () => {
    let headers: Record<string, string>;
    beforeAll(async () => {
      const { token, cookie } = await csrf(t.app);
      headers = {
        cookie,
        'x-csrf-token': token,
        origin: 'http://localhost:80',
        host: 'localhost:80',
      };
    });

    it('computes exact decimals with defaults and documented rounding', async () => {
      const res = await t.app.inject({ method: 'POST', url: probeUrl(), payload: body, headers });
      expect(res.statusCode).toBe(200);
      const json = res.json();
      expect(z.SubmitContractProbeResponse.safeParse(json).success).toBe(true);
      expect(matchesComponent('ContractProbeResult', json).ok).toBe(true);
      // 10.125 × 3 = 30.375 → HALF_UP at scale 2
      expect(json).toMatchObject({ scale: 2, rounding: 'HALF_UP', lineTotal: '30.38', note: null });
      expect(json).not.toHaveProperty('label');
    });

    it('honours query scale and header rounding', async () => {
      const res = await t.app.inject({
        method: 'POST',
        url: probeUrl(PROBE_ID, '?scale=2'),
        payload: { ...body, amount: '1.125', quantity: '1', label: 'banker' },
        headers: { ...headers, 'x-probe-rounding': 'HALF_EVEN' },
      });
      expect(res.json()).toMatchObject({
        lineTotal: '1.12',
        rounding: 'HALF_EVEN',
        label: 'banker',
      });
      const six = await t.app.inject({
        method: 'POST',
        url: probeUrl(PROBE_ID, '?scale=6'),
        payload: { ...body, amount: '0.1' },
        headers,
      });
      expect(six.json()).toMatchObject({ lineTotal: '0.300000' });
    });

    it.each([
      ['invalid path uuid', probeUrl('not-a-uuid'), body, {}, ['path.probeId']],
      ['query out of range', probeUrl(PROBE_ID, '?scale=7'), body, {}, ['query.scale']],
      ['query exponent text', probeUrl(PROBE_ID, '?scale=1e0'), body, {}, ['query.scale']],
      ['unknown query parameter', probeUrl(PROBE_ID, '?debug=true'), body, {}, ['query.debug']],
      [
        'invalid header enum',
        probeUrl(),
        body,
        { 'x-probe-rounding': 'DOWN' },
        ['header.X-Probe-Rounding'],
      ],
      ['decimal sent as number', probeUrl(), { ...body, amount: 10.125 }, {}, ['body.amount']],
      [
        'too many fraction digits',
        probeUrl(),
        { ...body, quantity: '1.1234567' },
        {},
        ['body.quantity'],
      ],
      [
        'impossible date',
        probeUrl(),
        { ...body, businessDate: '2026-02-30' },
        {},
        ['body.businessDate'],
      ],
      ['required nullable omitted', probeUrl(), { ...body, note: undefined }, {}, ['body.note']],
      ['optional sent as null', probeUrl(), { ...body, label: null }, {}, ['body.label']],
      ['unknown body field', probeUrl(), { ...body, isAdmin: true }, {}, ['body.isAdmin']],
    ])('400 for %s', async (_label, url, payload, extraHeaders, fields) => {
      const res = await t.app.inject({
        method: 'POST',
        url,
        payload,
        headers: { ...headers, ...extraHeaders },
      });
      const problem = expectProblem(res, 400, 'VALIDATION_FAILED');
      expect(problem.fieldErrors?.map((e) => e.field)).toEqual(fields);
    });

    it('400 MALFORMED_JSON for invalid JSON and 415 for unsupported media types', async () => {
      expectProblem(
        await t.app.inject({
          method: 'POST',
          url: probeUrl(),
          payload: '{bad',
          headers: { ...headers, 'content-type': 'application/json' },
        }),
        400,
        'MALFORMED_JSON',
      );
      expectProblem(
        await t.app.inject({
          method: 'POST',
          url: probeUrl(),
          payload: 'hello',
          headers: { ...headers, 'content-type': 'text/plain' },
        }),
        415,
        'UNSUPPORTED_MEDIA_TYPE',
      );
    });

    it('413 for bodies above the configured limit', async () => {
      const res = await t.app.inject({
        method: 'POST',
        url: probeUrl(),
        payload: JSON.stringify({ ...body, note: 'x'.repeat(2 * 1024 * 1024) }),
        headers: { ...headers, 'content-type': 'application/json' },
      });
      expectProblem(res, 413, 'PAYLOAD_TOO_LARGE');
    });
  });
});

describe('response contract validation', () => {
  const invalidStatus = {
    getStatus: async () => ({ status: 'ok', service: 'erp-api', leaked: 'secret' }),
  };

  it('returns 500 without leaking the payload in strict mode', async () => {
    const t = await startTestApp({
      customize: (b) => b.overrideProvider(SystemStatusService).useValue(invalidStatus),
    });
    try {
      const res = await t.app.inject({ method: 'GET', url: '/api/v1/system/status' });
      const problem = expectProblem(res, 500, 'RESPONSE_CONTRACT_VIOLATION');
      expect(JSON.stringify(problem)).not.toContain('secret');
    } finally {
      await t.close();
    }
  });

  it('passes the response through (logging only) in log mode', async () => {
    const t = await startTestApp({
      env: { CONTRACT_RESPONSE_VALIDATION: 'log' },
      customize: (b) => b.overrideProvider(SystemStatusService).useValue(invalidStatus),
    });
    try {
      const res = await t.app.inject({ method: 'GET', url: '/api/v1/system/status' });
      expect(res.statusCode).toBe(200);
    } finally {
      await t.close();
    }
  });
});

describe('database unavailable', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await startTestApp({
      withoutDatabase: true,
      env: { DATABASE_URL: 'postgres://nobody:nothing@127.0.0.1:1/none' },
    });
  });
  afterAll(async () => {
    await t?.close();
  });

  it('reports degraded status and fails readiness', async () => {
    const res = await t.app.inject({ method: 'GET', url: '/api/v1/system/status' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      status: 'degraded',
      database: { status: 'down', latencyMs: null, appliedMigrations: null },
    });
    const ready = await t.app.inject({ method: 'GET', url: '/health/ready' });
    expect(ready.statusCode).toBe(503);
    expect((await t.app.inject({ method: 'GET', url: '/health/live' })).statusCode).toBe(200);
  });
});

describe('media readiness', () => {
  it('reports unavailable without exposing media paths when the configured directory is a file', async () => {
    const root = mkdtempSync(join(tmpdir(), 'erp-readiness-'));
    const file = join(root, 'not-a-directory');
    writeFileSync(file, 'synthetic');
    let t: TestApp | undefined;
    try {
      t = await startTestApp({ env: { MEDIA_STORAGE_DIR: file } });
      const ready = await t.app.inject({ method: 'GET', url: '/health/ready' });
      expect(ready.statusCode).toBe(503);
      expect(ready.json()).toEqual({ status: 'unavailable' });
      expect((await t.app.inject({ method: 'GET', url: '/health/live' })).statusCode).toBe(200);
    } finally {
      await t?.close();
      rmSync(root, { recursive: true, force: true });
    }
  });
});
