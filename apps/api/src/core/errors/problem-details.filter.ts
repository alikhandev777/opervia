import { type ArgumentsHost, Catch, type ExceptionFilter, HttpException } from '@nestjs/common';
import type { ProblemDetails } from '@erp/contracts';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { PG, pgError } from '../db/pg-errors.ts';
import { AppError } from './app-error.ts';

const TITLES: Record<number, string> = {
  400: 'Bad request',
  401: 'Authentication required',
  403: 'Forbidden',
  404: 'Not found',
  405: 'Method not allowed',
  409: 'Conflict',
  413: 'Payload too large',
  415: 'Unsupported media type',
  422: 'Business rule violated',
  429: 'Too many requests',
  500: 'Internal server error',
  503: 'Service unavailable',
};

const HTTP_CODES: Record<number, string> = {
  400: 'BAD_REQUEST',
  401: 'UNAUTHENTICATED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  405: 'METHOD_NOT_ALLOWED',
  409: 'CONFLICT',
  413: 'PAYLOAD_TOO_LARGE',
  415: 'UNSUPPORTED_MEDIA_TYPE',
  429: 'RATE_LIMITED',
  503: 'SERVICE_UNAVAILABLE',
};

/** PostgreSQL constraint/trigger failures that escaped feature-level handling. */
const DATABASE_CODES: Record<string, { status: number; code: string; detail: string }> = {
  [PG.uniqueViolation]: {
    status: 409,
    code: 'DUPLICATE',
    detail: 'A record with the same unique key already exists.',
  },
  [PG.foreignKeyViolation]: {
    status: 422,
    code: 'REFERENCE_INVALID',
    detail: 'A referenced record does not exist in this organization.',
  },
  [PG.checkViolation]: {
    status: 422,
    code: 'CONSTRAINT_VIOLATION',
    detail: 'The data violates a database rule.',
  },
  [PG.exclusionViolation]: {
    status: 409,
    code: 'OVERLAP',
    detail: 'The record overlaps an existing one.',
  },
  [PG.serializationFailure]: {
    status: 409,
    code: 'CONCURRENCY_CONFLICT',
    detail: 'A concurrent change prevented this operation; retry.',
  },
  [PG.deadlockDetected]: {
    status: 409,
    code: 'CONCURRENCY_CONFLICT',
    detail: 'A concurrent change prevented this operation; retry.',
  },
  [PG.journalImmutable]: {
    status: 409,
    code: 'IMMUTABLE_RECORD',
    detail: 'Posted records cannot be changed; post a reversal instead.',
  },
  [PG.journalUnbalanced]: {
    status: 422,
    code: 'UNBALANCED_JOURNAL',
    detail: 'Debits and credits must be equal and non-zero.',
  },
  [PG.appendOnly]: { status: 409, code: 'IMMUTABLE_RECORD', detail: 'This record is append-only.' },
  [PG.periodInvalid]: {
    status: 422,
    code: 'PERIOD_CLOSED',
    detail: 'The fiscal period does not accept postings for this date.',
  },
  [PG.periodOutsideYear]: {
    status: 422,
    code: 'PERIOD_OUTSIDE_YEAR',
    detail: 'The fiscal period lies outside its fiscal year.',
  },
};

/** Fastify framework errors that are client errors, mapped to stable codes. */
const FASTIFY_CODES: Record<string, { status: number; code: string; detail: string }> = {
  FST_ERR_CTP_INVALID_MEDIA_TYPE: {
    status: 415,
    code: 'UNSUPPORTED_MEDIA_TYPE',
    detail: 'Unsupported request content type.',
  },
  FST_ERR_CTP_INVALID_CONTENT_LENGTH: {
    status: 400,
    code: 'MALFORMED_REQUEST',
    detail: 'Invalid Content-Length.',
  },
  FST_ERR_CTP_EMPTY_JSON_BODY: {
    status: 400,
    code: 'MALFORMED_JSON',
    detail: 'The JSON request body is empty.',
  },
  FST_ERR_CTP_INVALID_JSON_BODY: {
    status: 400,
    code: 'MALFORMED_JSON',
    detail: 'The request body is not valid JSON.',
  },
  FST_ERR_CTP_BODY_TOO_LARGE: {
    status: 413,
    code: 'PAYLOAD_TOO_LARGE',
    detail: 'The request body is too large.',
  },
};

export const PROBLEM_CONTENT_TYPE = 'application/problem+json; charset=utf-8';

export function problemType(code: string): string {
  return `urn:erp:problem:${code}`;
}

interface FastifyLikeError {
  statusCode?: number;
  code?: string;
}

/** Converts any thrown value into Problem Details. Unknown errors never leak internals. */
export function toProblem(
  exception: unknown,
  request: FastifyRequest,
): { status: number; body: ProblemDetails; unexpected: boolean } {
  const base = { instance: request.url.split('?')[0] ?? request.url, traceId: String(request.id) };
  if (exception instanceof AppError) {
    return {
      status: exception.status,
      unexpected: exception.status >= 500,
      body: {
        type: problemType(exception.code),
        title: exception.title,
        status: exception.status,
        code: exception.code,
        ...(exception.detail ? { detail: exception.detail } : {}),
        ...(exception.fieldErrors?.length ? { fieldErrors: exception.fieldErrors } : {}),
        ...base,
      },
    };
  }
  // Nest's Fastify adapter wraps body-parser failures in an HttpException whose cause is the
  // original FastifyError; map those to their stable codes.
  const cause =
    exception instanceof HttpException
      ? (exception.cause as FastifyLikeError | undefined)
      : undefined;
  if (cause?.code && FASTIFY_CODES[cause.code]) return toProblem(cause, request);
  if (exception instanceof HttpException) {
    const status = exception.getStatus();
    const code = HTTP_CODES[status] ?? (status >= 500 ? 'INTERNAL_ERROR' : 'BAD_REQUEST');
    return {
      status,
      unexpected: status >= 500,
      body: { type: problemType(code), title: TITLES[status] ?? 'Error', status, code, ...base },
    };
  }
  const database = pgError(exception);
  const dbMapped = database ? DATABASE_CODES[database.code] : undefined;
  if (dbMapped) {
    // Database integrity rules are the last line of defence; report them without SQL details.
    return {
      status: dbMapped.status,
      unexpected: false,
      body: {
        type: problemType(dbMapped.code),
        title: TITLES[dbMapped.status] ?? 'Error',
        status: dbMapped.status,
        code: dbMapped.code,
        detail: dbMapped.detail,
        ...base,
      },
    };
  }
  const fastifyError = exception as FastifyLikeError;
  // Fastify's JSON parser rethrows the parser's SyntaxError with statusCode 400.
  const isJsonSyntaxError = exception instanceof SyntaxError && fastifyError.statusCode === 400;
  const mapped = isJsonSyntaxError
    ? FASTIFY_CODES.FST_ERR_CTP_INVALID_JSON_BODY
    : fastifyError?.code
      ? FASTIFY_CODES[fastifyError.code]
      : undefined;
  if (mapped) {
    return {
      status: mapped.status,
      unexpected: false,
      body: {
        type: problemType(mapped.code),
        title: TITLES[mapped.status] ?? 'Error',
        status: mapped.status,
        code: mapped.code,
        detail: mapped.detail,
        ...base,
      },
    };
  }
  if (
    typeof fastifyError?.statusCode === 'number' &&
    fastifyError.statusCode >= 400 &&
    fastifyError.statusCode < 500
  ) {
    const status = fastifyError.statusCode;
    const code = HTTP_CODES[status] ?? 'BAD_REQUEST';
    return {
      status,
      unexpected: false,
      body: { type: problemType(code), title: TITLES[status] ?? 'Error', status, code, ...base },
    };
  }
  return {
    status: 500,
    unexpected: true,
    body: {
      type: problemType('INTERNAL_ERROR'),
      title: TITLES[500] as string,
      status: 500,
      code: 'INTERNAL_ERROR',
      ...base,
    },
  };
}

@Catch()
export class ProblemDetailsFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const request = http.getRequest<FastifyRequest>();
    const reply = http.getResponse<FastifyReply>();
    const { status, body, unexpected } = toProblem(exception, request);
    const log = {
      event: 'api_error',
      route: request.routeOptions?.url ?? 'unmatched',
      requestId: request.id,
      status,
      code: body.code,
    };
    if (unexpected) request.log.error(log, 'Unhandled error');
    else if (status >= 400) request.log.warn(log, 'Request rejected');
    void reply.status(status).header('content-type', PROBLEM_CONTENT_TYPE).send(body);
  }
}
