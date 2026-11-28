import type { FieldError } from '@erp/contracts';

/**
 * Application error carrying a stable machine code. Rendered as RFC 9457 Problem Details by
 * ProblemDetailsFilter. Never put SQL errors, secrets or internal state in `detail`.
 */
export class AppError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly title: string,
    readonly detail?: string,
    readonly fieldErrors?: FieldError[],
  ) {
    super(detail ?? title);
    this.name = 'AppError';
  }

  static validation(fieldErrors: FieldError[]): AppError {
    return new AppError(
      400,
      'VALIDATION_FAILED',
      'Request validation failed',
      'The request does not match the API contract.',
      fieldErrors,
    );
  }

  /** 404 — also used for records of other organizations (never reveal their existence). */
  static notFound(entity: string): AppError {
    return new AppError(404, 'NOT_FOUND', 'Not found', `${entity} not found.`);
  }

  static staleVersion(): AppError {
    return new AppError(
      409,
      'STALE_VERSION',
      'Conflict',
      'The record was changed by someone else; reload and retry.',
    );
  }

  static conflict(code: string, detail: string): AppError {
    return new AppError(409, code, 'Conflict', detail);
  }

  static unprocessable(code: string, detail: string, fieldErrors?: FieldError[]): AppError {
    return new AppError(422, code, 'Business rule violated', detail, fieldErrors);
  }
}
