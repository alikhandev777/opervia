import type { FieldError } from '@erp/contracts';
import type { OperationDefinition } from '@erp/contracts/operation-map';
import type { FastifyRequest } from 'fastify';
import type { z } from 'zod';
import { AppError } from '../errors/app-error.ts';

type Location = 'path' | 'query' | 'header' | 'body';

const INTEGER_TEXT = /^-?(0|[1-9][0-9]*)$/;
const NUMBER_TEXT = /^-?(0|[1-9][0-9]*)(\.[0-9]+)?$/;

export function issuesToFieldErrors(location: Location, issues: z.core.$ZodIssue[]): FieldError[] {
  const errors: FieldError[] = [];
  for (const issue of issues) {
    const base = [location, ...issue.path.map(String)].join('.');
    if (issue.code === 'unrecognized_keys') {
      for (const key of issue.keys) {
        errors.push({
          field: `${base}.${key}`,
          code: 'unrecognized_key',
          message: 'Unknown field',
        });
      }
    } else {
      errors.push({ field: base, code: issue.code, message: issue.message });
    }
  }
  return errors;
}

function parseWith(
  schema: z.ZodType | null,
  location: Location,
  value: unknown,
  errors: FieldError[],
): unknown {
  if (!schema) return undefined;
  const result = schema.safeParse(value);
  if (!result.success) {
    errors.push(...issuesToFieldErrors(location, result.error.issues));
    return undefined;
  }
  return result.data;
}

/**
 * Query strings are text; generated Zod coerces numbers with `Number()`, which would accept
 * "", " 1" and "1e0". This strict pre-pass keeps the contract's integer/number/boolean semantics
 * and rejects repeated scalar parameters before coercion (never silently widening validation).
 */
function precheckQuery(
  op: OperationDefinition,
  raw: Record<string, unknown>,
  errors: FieldError[],
) {
  const query: Record<string, unknown> = { ...raw };
  for (const param of op.parameters.query) {
    const value = query[param.name];
    if (value === undefined) continue;
    const field = `query.${param.name}`;
    if (Array.isArray(value)) {
      errors.push({
        field,
        code: 'duplicate_parameter',
        message: 'Parameter must not be repeated',
      });
      continue;
    }
    if (typeof value !== 'string') continue;
    const type: string = param.type;
    if (type === 'integer' && !INTEGER_TEXT.test(value)) {
      errors.push({ field, code: 'invalid_type', message: 'Expected an integer' });
    } else if (type === 'number' && !NUMBER_TEXT.test(value)) {
      errors.push({ field, code: 'invalid_type', message: 'Expected a number' });
    } else if (type === 'boolean') {
      if (value === 'true' || value === 'false') query[param.name] = value === 'true';
      else errors.push({ field, code: 'invalid_type', message: 'Expected true or false' });
    }
  }
  return query;
}

function collectHeaders(op: OperationDefinition, request: FastifyRequest, errors: FieldError[]) {
  const headers: Record<string, string> = {};
  for (const param of op.parameters.header) {
    const value = request.headers[param.name.toLowerCase()];
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      errors.push({
        field: `header.${param.name}`,
        code: 'duplicate_parameter',
        message: 'Header must not be repeated',
      });
      continue;
    }
    headers[param.name] = value;
  }
  return headers;
}

function mediaType(request: FastifyRequest): string | null {
  const header = request.headers['content-type'];
  return header ? (header.split(';')[0]?.trim().toLowerCase() ?? null) : null;
}

/** Validates every input location of a request against its contract operation. */
export function validateRequest(op: OperationDefinition, request: FastifyRequest) {
  const errors: FieldError[] = [];
  const params = parseWith(op.schemas.params, 'path', request.params ?? {}, errors);
  // Fields rejected by the strict pre-pass are not reported a second time by Zod.
  const precheckErrors: FieldError[] = [];
  const prechecked = precheckQuery(
    op,
    (request.query ?? {}) as Record<string, unknown>,
    precheckErrors,
  );
  const zodQueryErrors: FieldError[] = [];
  const query = parseWith(op.schemas.query, 'query', prechecked, zodQueryErrors);
  const rejected = new Set(precheckErrors.map((e) => e.field));
  errors.push(...precheckErrors, ...zodQueryErrors.filter((e) => !rejected.has(e.field)));
  if (!op.schemas.query) {
    // Operations without declared query parameters accept none (explicit allowlist).
    for (const key of Object.keys((request.query ?? {}) as Record<string, unknown>)) {
      errors.push({
        field: `query.${key}`,
        code: 'unrecognized_key',
        message: 'Unknown query parameter',
      });
    }
  }
  const headers = parseWith(
    op.schemas.header,
    'header',
    collectHeaders(op, request, errors),
    errors,
  );

  let body: unknown;
  const hasBody = request.body !== undefined && request.body !== null;
  if (op.requestBody) {
    const type = mediaType(request);
    const allowed = op.requestBody.mediaTypes as readonly string[];
    if (hasBody && (!type || !allowed.includes(type))) {
      throw new AppError(
        415,
        'UNSUPPORTED_MEDIA_TYPE',
        'Unsupported media type',
        `Expected one of: ${allowed.join(', ')}`,
      );
    }
    if (!hasBody && op.requestBody.required) {
      errors.push({ field: 'body', code: 'required', message: 'Request body is required' });
    } else if (hasBody && (op.requestBody as { binary?: boolean }).binary) {
      // Binary uploads arrive as a Buffer from the image content-type parser; content sniffing
      // (magic bytes) is done by the owning use case.
      if (!Buffer.isBuffer(request.body) || request.body.length === 0) {
        errors.push({
          field: 'body',
          code: 'invalid_type',
          message: 'Expected a non-empty binary body',
        });
      } else {
        body = request.body;
      }
    } else if (hasBody) {
      body = parseWith(op.schemas.body, 'body', request.body, errors);
    }
  } else if (hasBody) {
    errors.push({
      field: 'body',
      code: 'not_allowed',
      message: 'This operation does not accept a request body',
    });
  }

  if (errors.length) throw AppError.validation(errors);
  return { operationId: op.operationId, params, query, headers, body };
}
