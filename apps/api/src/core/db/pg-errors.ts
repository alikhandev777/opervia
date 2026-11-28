/** Extracts the PostgreSQL error (drizzle wraps driver errors in `cause`). */
export interface PgErrorInfo {
  code: string;
  constraint: string | undefined;
}

export function pgError(error: unknown): PgErrorInfo | null {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current && typeof current === 'object'; depth++) {
    const candidate = current as { code?: unknown; constraint?: unknown; cause?: unknown };
    if (typeof candidate.code === 'string' && /^[0-9A-Z]{5}$/.test(candidate.code)) {
      return {
        code: candidate.code,
        constraint: typeof candidate.constraint === 'string' ? candidate.constraint : undefined,
      };
    }
    current = candidate.cause;
  }
  return null;
}

export const PG = {
  uniqueViolation: '23505',
  foreignKeyViolation: '23503',
  checkViolation: '23514',
  exclusionViolation: '23P01',
  serializationFailure: '40001',
  deadlockDetected: '40P01',
  journalImmutable: 'ERP01',
  journalUnbalanced: 'ERP02',
  appendOnly: 'ERP03',
  periodInvalid: 'ERP04',
  periodOutsideYear: 'ERP05',
} as const;

export function isPgError(error: unknown, code: string, constraint?: string): boolean {
  const info = pgError(error);
  return Boolean(
    info && info.code === code && (constraint === undefined || info.constraint === constraint),
  );
}
