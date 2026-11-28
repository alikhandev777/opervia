import type { ApiError } from '@erp/api-client';

/**
 * Maps contract field paths (`body.amount`, `query.scale`, `header.X-Probe-Rounding`) from a
 * Problem Details response onto form field names. Unmapped errors are returned for a form banner.
 */
export function mapServerFieldErrors(
  error: ApiError,
  fieldMap: Record<string, string>,
): { fields: Record<string, string>; unmapped: string[] } {
  const fields: Record<string, string> = {};
  const unmapped: string[] = [];
  for (const fieldError of error.fieldErrors) {
    const target = fieldMap[fieldError.field];
    if (target && !fields[target]) fields[target] = fieldError.message;
    else if (!target) unmapped.push(`${fieldError.field}: ${fieldError.message}`);
  }
  return { fields, unmapped };
}
