/**
 * Proves the generated Zod validators faithfully implement the bundled OpenAPI 3.1 schemas.
 *
 * Every corpus value is validated by (a) the Orval-generated Zod schema the API uses at runtime
 * and (b) AJV (JSON Schema 2020-12, the OpenAPI 3.1 dialect) compiled directly from
 * dist/openapi.json. Results must agree with each other AND with the expected outcome.
 * Known, reviewed divergences are listed explicitly; any new divergence fails CI.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormatsModule from 'ajv-formats';
import { describe, expect, it } from 'vitest';
import type { ZodType } from 'zod';
import * as z from '../src/zod.ts';
import { operationMap } from '../src/operation-map.ts';

const bundle = JSON.parse(
  readFileSync(join(import.meta.dirname, '..', 'dist', 'openapi.json'), 'utf8'),
) as { components: { schemas: Record<string, unknown> } };

const ajv = new Ajv2020({ allErrors: true, strict: true });
ajv.addVocabulary(['example', 'discriminator', 'xml', 'externalDocs']);
const addFormats = addFormatsModule as unknown as (a: Ajv2020) => void;
addFormats(ajv);
const COMPONENTS_ID = 'urn:erp:components';
const rewriteRefs = (node: unknown): unknown => {
  if (Array.isArray(node)) return node.map(rewriteRefs);
  if (node && typeof node === 'object') {
    return Object.fromEntries(
      Object.entries(node).map(([k, v]) => [
        k,
        k === '$ref' && typeof v === 'string'
          ? v.replace('#/components/schemas/', `${COMPONENTS_ID}#/$defs/`)
          : rewriteRefs(v),
      ]),
    );
  }
  return node;
};
ajv.addSchema({ $id: COMPONENTS_ID, $defs: rewriteRefs(bundle.components.schemas) });
const ajvFor = (component: string) => {
  const validate = ajv.getSchema(`${COMPONENTS_ID}#/$defs/${component}`);
  if (!validate) throw new Error(`No AJV schema for ${component}`);
  return validate;
};

interface Case {
  name: string;
  value: unknown;
  valid: boolean;
  /** Reviewed divergence: AJV accepts, generated Zod rejects (Zod is stricter, never wider). */
  zodStricter?: boolean;
}

function checkAgreement(component: string, zodSchema: ZodType, cases: Case[]) {
  const validate = ajvFor(component);
  for (const c of cases) {
    it(`${component}: ${c.name}`, () => {
      const zodOk = zodSchema.safeParse(c.value).success;
      const ajvOk = validate(c.value) as boolean;
      expect(zodOk, 'zod result').toBe(c.valid);
      if (c.zodStricter) {
        expect(ajvOk, 'documented divergence: AJV accepts').toBe(true);
      } else {
        expect(ajvOk, 'ajv result').toBe(c.valid);
      }
    });
  }
}

const probe = {
  amount: '10.50',
  quantity: '3',
  currency: 'PKR',
  businessDate: '2026-11-28',
  note: null,
};

describe('ContractProbeRequest (request body)', () => {
  checkAgreement('ContractProbeRequest', z.SubmitContractProbeBody, [
    { name: 'minimal valid', value: probe, valid: true },
    { name: 'with optional label', value: { ...probe, label: 'x' }, valid: true },
    { name: 'nullable note as string', value: { ...probe, note: 'hello' }, valid: true },
    { name: 'negative decimal', value: { ...probe, amount: '-1.5' }, valid: true },
    { name: 'max precision', value: { ...probe, amount: '99999999999999.999999' }, valid: true },
    { name: 'zero', value: { ...probe, amount: '0' }, valid: true },
    { name: 'leap day', value: { ...probe, businessDate: '2024-02-29' }, valid: true },
    { name: 'decimal as JSON number', value: { ...probe, amount: 10.5 }, valid: false },
    { name: 'too many fraction digits', value: { ...probe, amount: '1.1234567' }, valid: false },
    { name: 'leading zero', value: { ...probe, amount: '01.5' }, valid: false },
    { name: 'exponent notation', value: { ...probe, amount: '1e3' }, valid: false },
    { name: 'empty string', value: { ...probe, amount: '' }, valid: false },
    { name: 'whitespace', value: { ...probe, amount: ' 1' }, valid: false },
    { name: 'trailing dot', value: { ...probe, amount: '1.' }, valid: false },
    { name: '15 integer digits', value: { ...probe, amount: '100000000000000' }, valid: false },
    { name: 'lower-case currency', value: { ...probe, currency: 'pkr' }, valid: false },
    { name: 'impossible date', value: { ...probe, businessDate: '2026-02-30' }, valid: false },
    { name: 'non-leap 29 Feb', value: { ...probe, businessDate: '2026-02-29' }, valid: false },
    {
      name: 'datetime as date',
      value: { ...probe, businessDate: '2026-11-28T00:00:00Z' },
      valid: false,
    },
    { name: 'required nullable missing', value: { ...probe, note: undefined }, valid: false },
    { name: 'optional sent as null', value: { ...probe, label: null }, valid: false },
    { name: 'optional below minLength', value: { ...probe, label: '' }, valid: false },
    { name: 'optional above maxLength', value: { ...probe, label: 'x'.repeat(41) }, valid: false },
    { name: 'nullable above maxLength', value: { ...probe, note: 'x'.repeat(201) }, valid: false },
    { name: 'unknown field', value: { ...probe, extra: true }, valid: false },
    { name: 'not an object', value: 'nope', valid: false },
  ]);
});

const status = {
  status: 'ok',
  service: 'erp-api',
  apiVersion: '0.1.0',
  serverTime: '2026-11-28T10:15:30.000Z',
  database: { status: 'up', latencyMs: 3, appliedMigrations: 1 },
};

describe('SystemStatus (response body)', () => {
  checkAgreement('SystemStatus', z.GetSystemStatusResponse, [
    { name: 'valid', value: status, valid: true },
    {
      name: 'nullable integers null',
      value: { ...status, database: { status: 'down', latencyMs: null, appliedMigrations: null } },
      valid: true,
    },
    {
      name: 'offset timestamp',
      value: { ...status, serverTime: '2026-11-28T15:15:30+05:00' },
      valid: true,
    },
    {
      name: 'timestamp without zone',
      value: { ...status, serverTime: '2026-11-28T10:15:30' },
      valid: false,
    },
    { name: 'unknown enum', value: { ...status, status: 'meh' }, valid: false },
    {
      name: 'non-integer latency',
      value: { ...status, database: { ...status.database, latencyMs: 1.5 } },
      valid: false,
    },
    {
      name: 'negative latency',
      value: { ...status, database: { ...status.database, latencyMs: -1 } },
      valid: false,
    },
    {
      name: 'nested unknown field',
      value: { ...status, database: { ...status.database, password: 'x' } },
      valid: false,
    },
    { name: 'top-level unknown field', value: { ...status, debug: {} }, valid: false },
  ]);
});

describe('Uuid (path parameter)', () => {
  const uuid = z.SubmitContractProbeParams;
  const wrap = (probeId: unknown) => ({ probeId });
  // Compare the inner Uuid component; Zod params schema wraps it in a strict object.
  const zodUuid = { safeParse: (v: unknown) => uuid.safeParse(wrap(v)) } as unknown as ZodType;
  checkAgreement('Uuid', zodUuid, [
    { name: 'v7', value: '0192f3c4-8a6b-7cde-9f01-23456789abcd', valid: true },
    { name: 'v4 upper-case', value: '3F2504E0-4F89-41D3-9A0C-0305E82C3301', valid: true },
    { name: 'not a uuid', value: 'abc', valid: false },
    { name: 'missing hyphens', value: '0192f3c48a6b7cde9f0123456789abcd', valid: false },
    // Reviewed divergences: ajv-formats accepts URN prefixes and invalid version/variant nibbles;
    // the generated Zod (RFC 9562) rejects them. Zod is the runtime validator, so this narrows.
    {
      name: 'urn prefix',
      value: 'urn:uuid:0192f3c4-8a6b-7cde-9f01-23456789abcd',
      valid: false,
      zodStricter: true,
    },
    {
      name: 'invalid version nibble',
      value: '0192f3c4-8a6b-0cde-9f01-23456789abcd',
      valid: false,
      zodStricter: true,
    },
  ]);
});

describe('query and header schemas', () => {
  it('coerces numeric query strings and applies defaults', () => {
    expect(z.SubmitContractProbeQueryParams.parse({ scale: '4' })).toEqual({ scale: 4 });
    expect(z.SubmitContractProbeQueryParams.parse({})).toEqual({ scale: 2 });
  });
  it('rejects out-of-range, non-numeric and unknown query parameters', () => {
    expect(z.SubmitContractProbeQueryParams.safeParse({ scale: '7' }).success).toBe(false);
    expect(z.SubmitContractProbeQueryParams.safeParse({ scale: 'abc' }).success).toBe(false);
    expect(z.SubmitContractProbeQueryParams.safeParse({ scale: '1.5' }).success).toBe(false);
    expect(z.SubmitContractProbeQueryParams.safeParse({ other: '1' }).success).toBe(false);
  });
  it('documents that z.coerce widens "" and exponent text, which the API layer prechecks', () => {
    // These are why apps/api performs a strict integer-text check before Zod coercion.
    expect(z.SubmitContractProbeQueryParams.safeParse({ scale: '' }).success).toBe(true);
    expect(z.SubmitContractProbeQueryParams.safeParse({ scale: '1e0' }).success).toBe(true);
  });
  it('validates header enums with defaults', () => {
    expect(z.SubmitContractProbeHeader.parse({})).toEqual({ 'X-Probe-Rounding': 'HALF_UP' });
    expect(z.SubmitContractProbeHeader.safeParse({ 'X-Probe-Rounding': 'DOWN' }).success).toBe(
      false,
    );
  });
});

describe('operation map', () => {
  it('binds every operation to generated validators consistent with its parameters', () => {
    for (const op of Object.values(operationMap)) {
      expect(op.schemas.params === null).toBe(op.parameters.path.length === 0);
      expect(op.schemas.query === null).toBe(op.parameters.query.length === 0);
      expect(op.schemas.header === null).toBe(op.parameters.header.length === 0);
      // Binary bodies (x-erp-binary-body) and non-JSON success responses carry no Zod schema.
      const binaryBody = (op.requestBody as { binary?: boolean } | null)?.binary === true;
      const jsonResponse = (
        (op.responseMediaTypes as Record<string, readonly string[] | undefined>)[
          String(op.successStatus)
        ] ?? []
      ).includes('application/json');
      expect(op.schemas.body === null).toBe(op.requestBody === null || binaryBody);
      expect(op.schemas.response === null).toBe(op.successStatus === 204 || !jsonResponse);
      expect(op.scope !== 'organization' || op.permissions.length > 0).toBe(true);
      expect(op.method === 'GET' || op.requiresCsrf).toBe(true);
    }
  });
});
