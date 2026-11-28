/**
 * Contract conformance (spec §3.1.5): boots real Nest/Fastify and asserts every released operation
 * maps to exactly one handler, no undocumented application route exists, and bootstrap fails
 * closed for unbound or duplicated handlers.
 */
import { Controller, Get } from '@nestjs/common';
import { operationMap } from '@erp/contracts/operation-map';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ContractRegistry, expectedOperations } from '../src/core/contract/contract-registry.ts';
import { ContractRoute, toNestPath } from '../src/core/contract/contract-route.decorator.ts';
import { INFRASTRUCTURE_ROUTES } from '../src/core/health/health.controller.ts';
import { startTestApp, type TestApp } from './helpers/test-app.ts';

function applicationRoutes(t: TestApp) {
  // Fastify auto-registers HEAD for every GET route; those are not separate public routes.
  return t.routes
    .filter((r) => r.method !== 'HEAD')
    .map((r) => `${r.method} ${r.url}`)
    .sort();
}

const operationRoute = (id: keyof typeof operationMap) =>
  `${operationMap[id].method} /api/v1/${toNestPath(operationMap[id].path)}`;

describe('with the contract probe enabled (development/test)', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await startTestApp();
  });
  afterAll(async () => {
    await t?.close();
  });

  it('binds every expected operation to exactly one handler', () => {
    const registry = t.app.get(ContractRegistry);
    const bound = registry
      .boundHandlers()
      .filter((h) => h.operationId)
      .map((h) => h.operationId);
    expect(bound.sort()).toEqual(expectedOperations(t.config).sort());
    expect(new Set(bound).size).toBe(bound.length);
  });

  it('exposes no undocumented application routes', () => {
    const expected = [
      ...expectedOperations(t.config).map(operationRoute),
      ...INFRASTRUCTURE_ROUTES.filter((r) => !r.when).map((r) => `${r.method} ${r.url}`),
    ].sort();
    expect(applicationRoutes(t)).toEqual(expected);
  });

  it('every infrastructure handler is explicitly registered', () => {
    const registry = t.app.get(ContractRegistry);
    const infra = registry.boundHandlers().filter((h) => !h.operationId);
    expect(infra.every((h) => h.infrastructure)).toBe(true);
  });

  it('returns Problem Details for unknown routes', async () => {
    const res = await t.app.inject({ method: 'GET', url: '/api/v1/definitely-not-a-route' });
    expect(res.statusCode).toBe(404);
    expect(res.headers['content-type']).toContain('application/problem+json');
    expect(res.json()).toMatchObject({ code: 'NOT_FOUND', status: 404 });
  });
});

describe('with the contract probe disabled (production shape)', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await startTestApp({ env: { CONTRACT_PROBE_ENABLED: 'false' } });
  });
  afterAll(async () => {
    await t?.close();
  });

  it('does not expose non-production operations', async () => {
    expect(expectedOperations(t.config)).not.toContain('submitContractProbe');
    expect(applicationRoutes(t)).not.toContain(operationRoute('submitContractProbe'));
    const res = await t.app.inject({
      method: 'POST',
      url: '/api/v1/system/contract-probes/0192f3c4-8a6b-7cde-9f01-23456789abcd',
      payload: {},
    });
    expect(res.statusCode).toBe(404);
  });
});

describe('with API docs enabled', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await startTestApp({ env: { API_DOCS_ENABLED: 'true' } });
  });
  afterAll(async () => {
    await t?.close();
  });

  it('serves the canonical bundle and only adds routes under /api/docs', async () => {
    const extras = applicationRoutes(t).filter(
      (r) => !r.includes('/api/v1/') && !r.startsWith('GET /health/'),
    );
    expect(extras.length).toBeGreaterThan(0);
    expect(extras.every((r) => r.startsWith('GET /api/docs'))).toBe(true);
    const res = await t.app.inject({ method: 'GET', url: '/api/docs/json' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ openapi: '3.1.0', info: { title: 'ERP API' } });
  });
});

describe('fail-closed bootstrap', () => {
  @Controller()
  class UnboundController {
    @Get('rogue')
    rogue() {
      return { leaked: true };
    }
  }

  @Controller()
  class DuplicateStatusController {
    @ContractRoute('getSystemStatus')
    duplicate() {
      return {};
    }
  }

  it('refuses to start with a handler that is not contract-bound', async () => {
    await expect(startTestApp({ extraControllers: [UnboundController] })).rejects.toThrow(
      /UnboundController\.rogue has no @ContractRoute/,
    );
  });

  it('refuses to start when an operation is bound twice', async () => {
    // Fastify rejects the duplicate method+path first; the registry check is defence in depth.
    await expect(startTestApp({ extraControllers: [DuplicateStatusController] })).rejects.toThrow(
      /getSystemStatus must be bound exactly once|Method 'GET' already declared for route '\/api\/v1\/system\/status'/,
    );
  });
});
