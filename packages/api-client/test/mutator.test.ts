import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { getSystemStatus, submitContractProbe } from '../src/index.ts';
import { ApiError, configureApiClient, resetCsrfToken } from '../src/mutator.ts';
import { getGetCsrfTokenMockHandler, getGetSystemStatusMockHandler } from './mocks/index.ts';

// jsdom provides location.origin, so the generated relative MSW handlers resolve as in a browser.
const BASE = `${location.origin}/api/v1`;
const PROBE_ID = '0192f3c4-8a6b-7cde-9f01-23456789abcd';
const probeBody = {
  amount: '1',
  quantity: '1',
  currency: 'PKR',
  businessDate: '2026-11-28',
  note: null,
};
const problem = (status: number, code: string) =>
  HttpResponse.json(
    { type: `urn:erp:problem:${code}`, title: code, status, code, traceId: 't-1' },
    { status, headers: { 'content-type': 'application/problem+json' } },
  );

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => {
  resetCsrfToken();
  configureApiClient({ baseUrl: BASE, getScope: () => ({}), onUnauthenticated: () => undefined });
});

describe('apiFetch', () => {
  it('performs safe requests without fetching a CSRF token', async () => {
    const csrfSpy = vi.fn();
    server.use(
      getGetSystemStatusMockHandler({
        status: 'ok',
        service: 'erp-api',
        apiVersion: '0.1.0',
        serverTime: '2026-11-28T00:00:00Z',
        database: { status: 'up', latencyMs: 1, appliedMigrations: 1 },
      }),
      http.get(`${BASE}/auth/csrf`, () => {
        csrfSpy();
        return HttpResponse.json({ token: 'x'.repeat(40), headerName: 'X-CSRF-Token' });
      }),
    );
    const status = await getSystemStatus();
    expect(status.database.status).toBe('up');
    expect(csrfSpy).not.toHaveBeenCalled();
  });

  it('fetches the CSRF token once and sends it on mutations, with scope hints', async () => {
    const token = 't'.repeat(43);
    const csrfCalls = vi.fn();
    const seen: Headers[] = [];
    configureApiClient({ getScope: () => ({ organizationId: 'org-1', branchId: 'br-1' }) });
    server.use(
      getGetCsrfTokenMockHandler(() => {
        csrfCalls();
        return { token, headerName: 'X-CSRF-Token' };
      }),
      http.post(`${BASE}/system/contract-probes/:probeId`, ({ request }) => {
        seen.push(request.headers);
        return HttpResponse.json({ ok: true });
      }),
    );
    await submitContractProbe(PROBE_ID, probeBody);
    await submitContractProbe(
      PROBE_ID,
      probeBody,
      { scale: 3 },
      { 'X-Probe-Rounding': 'HALF_EVEN' },
    );
    expect(csrfCalls).toHaveBeenCalledTimes(1);
    expect(seen[0]?.get('x-csrf-token')).toBe(token);
    expect(seen[0]?.get('x-organization-id')).toBe('org-1');
    expect(seen[0]?.get('x-branch-id')).toBe('br-1');
    expect(seen[1]?.get('x-probe-rounding')).toBe('HALF_EVEN');
  });

  it('converts Problem Details into a typed ApiError with field errors', async () => {
    server.use(
      getGetCsrfTokenMockHandler({ token: 'a'.repeat(40), headerName: 'X-CSRF-Token' }),
      http.post(`${BASE}/system/contract-probes/:probeId`, () =>
        HttpResponse.json(
          {
            type: 'urn:erp:problem:VALIDATION_FAILED',
            title: 'Request validation failed',
            status: 400,
            code: 'VALIDATION_FAILED',
            fieldErrors: [{ field: 'body.amount', code: 'invalid_type', message: 'bad' }],
          },
          { status: 400, headers: { 'content-type': 'application/problem+json' } },
        ),
      ),
    );
    const error = await submitContractProbe(PROBE_ID, probeBody).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 400, code: 'VALIDATION_FAILED' });
    expect((error as ApiError).fieldErrors).toEqual([
      { field: 'body.amount', code: 'invalid_type', message: 'bad' },
    ]);
  });

  it('retries exactly once with a fresh token after CSRF_INVALID, never on other failures', async () => {
    let csrfIssued = 0;
    let probeCalls = 0;
    let activeOrg = 'org-1';
    configureApiClient({ getScope: () => ({ organizationId: activeOrg, branchId: null }) });
    server.use(
      getGetCsrfTokenMockHandler(() => ({
        token: `token-${++csrfIssued}`.padEnd(40, '0'),
        headerName: 'X-CSRF-Token',
      })),
      http.post(`${BASE}/system/contract-probes/:probeId`, ({ request }) => {
        probeCalls++;
        expect(request.headers.get('x-organization-id')).toBe('org-1');
        expect(request.headers.get('x-branch-id')).toBe('');
        activeOrg = 'org-2';
        return request.headers.get('x-csrf-token')?.startsWith('token-2')
          ? HttpResponse.json({ ok: true })
          : problem(403, 'CSRF_INVALID');
      }),
    );
    await expect(submitContractProbe(PROBE_ID, probeBody)).resolves.toEqual({ ok: true });
    expect(probeCalls).toBe(2);

    probeCalls = 0;
    server.use(
      http.post(
        `${BASE}/system/contract-probes/:probeId`,
        () => (probeCalls++, problem(500, 'INTERNAL_ERROR')),
      ),
    );
    await expect(submitContractProbe(PROBE_ID, probeBody)).rejects.toMatchObject({ status: 500 });
    expect(probeCalls).toBe(1);
  });

  it('invokes the session-expiry callback on 401', async () => {
    const onUnauthenticated = vi.fn();
    configureApiClient({ onUnauthenticated });
    server.use(http.get(`${BASE}/system/status`, () => problem(401, 'UNAUTHENTICATED')));
    await expect(getSystemStatus()).rejects.toMatchObject({ status: 401, code: 'UNAUTHENTICATED' });
    expect(onUnauthenticated).toHaveBeenCalledTimes(1);
  });

  it('reports network failures as NETWORK_ERROR and propagates aborts', async () => {
    server.use(http.get(`${BASE}/system/status`, () => HttpResponse.error()));
    await expect(getSystemStatus()).rejects.toMatchObject({ status: 0, code: 'NETWORK_ERROR' });

    const controller = new AbortController();
    server.use(
      http.get(`${BASE}/system/status`, async () => {
        await new Promise((r) => setTimeout(r, 200));
        return HttpResponse.json({});
      }),
    );
    const pending = getSystemStatus({ signal: controller.signal });
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  });
});
