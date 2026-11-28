import { operationMap } from '@erp/contracts/operation-map';
import type { FastifyRequest } from 'fastify';
import { describe, expect, it } from 'vitest';
import { AppError } from '../errors/app-error.ts';
import { toNestPath } from './contract-route.decorator.ts';
import { validateRequest } from './request-validation.ts';

const op = operationMap.submitContractProbe;
const validBody = {
  amount: '2.5',
  quantity: '4',
  currency: 'PKR',
  businessDate: '2026-11-28',
  note: null,
};

function request(
  overrides: Partial<Record<'params' | 'query' | 'headers' | 'body', unknown>> = {},
) {
  return {
    params: { probeId: '0192f3c4-8a6b-7cde-9f01-23456789abcd' },
    query: {},
    headers: { 'content-type': 'application/json' },
    body: validBody,
    ...overrides,
  } as unknown as FastifyRequest;
}

function fieldErrors(fn: () => unknown) {
  try {
    fn();
  } catch (error) {
    if (error instanceof AppError)
      return error.fieldErrors?.map((e) => `${e.field}:${e.code}`) ?? [];
    throw error;
  }
  throw new Error('expected validation to fail');
}

describe('toNestPath', () => {
  it('converts OpenAPI templates to Nest params', () => {
    expect(toNestPath('/system/contract-probes/{probeId}')).toBe('system/contract-probes/:probeId');
  });
});

describe('validateRequest', () => {
  it('returns coerced and defaulted values', () => {
    const result = validateRequest(op, request({ query: { scale: '3' } }));
    expect(result.query).toEqual({ scale: 3 });
    expect(result.headers).toEqual({ 'X-Probe-Rounding': 'HALF_UP' });
    expect(result.body).toEqual(validBody);
  });

  it('reads declared headers case-insensitively', () => {
    const result = validateRequest(
      op,
      request({ headers: { 'content-type': 'application/json', 'x-probe-rounding': 'HALF_EVEN' } }),
    );
    expect(result.headers).toEqual({ 'X-Probe-Rounding': 'HALF_EVEN' });
  });

  it.each([[''], [' 1'], ['1e0'], ['1.0'], ['0x2']])(
    'rejects non-integer query text %j before coercion',
    (scale) => {
      expect(fieldErrors(() => validateRequest(op, request({ query: { scale } })))).toEqual([
        'query.scale:invalid_type',
      ]);
    },
  );

  it('rejects repeated query parameters and unknown query parameters', () => {
    expect(
      fieldErrors(() => validateRequest(op, request({ query: { scale: ['1', '2'] } }))),
    ).toEqual(['query.scale:duplicate_parameter']);
    expect(fieldErrors(() => validateRequest(op, request({ query: { debug: '1' } })))).toEqual([
      'query.debug:unrecognized_key',
    ]);
  });

  it('requires a body and rejects the wrong media type', () => {
    expect(fieldErrors(() => validateRequest(op, request({ body: undefined })))).toEqual([
      'body:required',
    ]);
    expect(() =>
      validateRequest(op, request({ headers: { 'content-type': 'text/plain' }, body: 'x' })),
    ).toThrow(expect.objectContaining({ status: 415 }));
  });

  it('rejects a body on operations without a request body', () => {
    expect(
      fieldErrors(() =>
        validateRequest(operationMap.getSystemStatus, request({ params: {}, body: { a: 1 } })),
      ),
    ).toEqual(['body:not_allowed']);
  });

  it('collects errors from every location at once', () => {
    const errors = fieldErrors(() =>
      validateRequest(
        op,
        request({
          params: { probeId: 'nope' },
          query: { scale: '9' },
          headers: { 'content-type': 'application/json', 'x-probe-rounding': 'DOWN' },
          body: { ...validBody, amount: 1 },
        }),
      ),
    );
    expect(errors).toEqual([
      'path.probeId:invalid_format',
      'query.scale:too_big',
      'header.X-Probe-Rounding:invalid_value',
      'body.amount:invalid_type',
    ]);
  });
});
