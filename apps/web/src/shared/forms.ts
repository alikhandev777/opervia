import { type ApiError, isApiError } from '@erp/api-client';

/** First displayable message of a TanStack Form field's errors. */
export function fieldError(errors: readonly unknown[]): string | undefined {
  const first = errors.find((e) => e !== undefined && e !== null && e !== '');
  if (first === undefined) return undefined;
  return typeof first === 'string'
    ? first
    : String((first as { message?: unknown }).message ?? first);
}

/** Any TanStack Form instance (its setFieldMeta is generic over the form's field names). */
interface ServerErrorTarget {
  setFieldMeta(name: never, updater: never): void;
}
type SetMeta = (
  name: string,
  updater: (prev: { errorMap: Record<string, unknown> }) => unknown,
) => void;

/**
 * Applies Problem Details field errors (`body.email`, `body.lines.0`) to TanStack Form fields via
 * the `onServer` error slot. Returns a banner message for errors without a matching field.
 */
export function applyServerErrors(
  form: ServerErrorTarget,
  error: unknown,
  mapField: (field: string) => string | null = (field) =>
    field.startsWith('body.') ? field.slice(5) : null,
): string {
  if (!isApiError(error)) return error instanceof Error ? error.message : 'Unexpected error';
  const unmapped: string[] = [];
  for (const fe of error.fieldErrors) {
    const target = mapField(fe.field);
    if (target) {
      (form.setFieldMeta as unknown as SetMeta).call(form, target, (prev) => ({
        ...prev,
        errorMap: { ...prev.errorMap, onServer: fe.message },
      }));
    } else {
      unmapped.push(fe.message);
    }
  }
  return problemMessage(error, unmapped);
}

export function problemMessage(error: unknown, extra?: string[]): string {
  if (!isApiError(error)) return error instanceof Error ? error.message : 'Unexpected error';
  const e = error as ApiError;
  const base = e.problem?.detail ?? e.message;
  // Without a form to place them on, name the offending fields ("country: …") in the message.
  const details =
    extra ??
    (e.fieldErrors ?? []).map(
      (fe) => `${fe.field.replace(/^(body|query|params)\./, '')}: ${fe.message}`,
    );
  return [base, ...details].filter(Boolean).join(' ');
}

/** Listener that clears a server error as soon as the user edits the field. */
export const clearServerError = {
  onChange: ({
    fieldApi,
  }: {
    fieldApi: { setMeta: (u: (p: { errorMap: Record<string, unknown> }) => unknown) => void };
  }) =>
    fieldApi.setMeta((prev) => ({ ...prev, errorMap: { ...prev.errorMap, onServer: undefined } })),
};
