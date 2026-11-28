import { isApiError } from '@erp/api-client';
import type { ContractProbeResult } from '@erp/contracts';
import {
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  ErrorState,
  Input,
  Label,
  MoneyInput,
} from '@erp/ui';
import { useForm } from '@tanstack/react-form';
import { useId, useState, type ReactNode } from 'react';
import { useContractProbe } from '../api/system-api.ts';
import {
  PROBE_SERVER_FIELD_MAP,
  type ProbeFormValues,
  ROUNDING_MODES,
  toProbeRequest,
  validateProbeBody,
} from '../utils/contract-probe-schema.ts';
import { mapServerFieldErrors } from '../utils/server-errors.ts';

const DEFAULTS: ProbeFormValues = {
  amount: '10.125',
  quantity: '3',
  currency: 'PKR',
  businessDate: '2026-11-28',
  note: '',
  label: '',
  scale: '2',
  rounding: 'HALF_UP',
};

function errorText(errors: readonly unknown[]): string | undefined {
  const first = errors.find((e) => e !== undefined && e !== null && e !== '');
  if (first === undefined) return undefined;
  return typeof first === 'string'
    ? first
    : String((first as { message?: unknown }).message ?? first);
}

function FieldShell({
  id,
  label,
  error,
  hint,
  children,
}: {
  id: string;
  label: string;
  error?: string | undefined;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      {children}
      {error ? (
        <p id={`${id}-error`} role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : hint ? (
        <p id={`${id}-hint`} className="text-xs text-muted-foreground">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

const SELECT_CLASS = 'h-9 rounded-md border border-input bg-card px-3 text-sm';

export function ContractProbeForm({
  onResult,
}: {
  onResult: (result: ContractProbeResult) => void;
}) {
  const probe = useContractProbe();
  const baseId = useId();
  const [banner, setBanner] = useState<{ message: string; reference?: string | undefined } | null>(
    null,
  );
  const [clientValidation, setClientValidation] = useState(true);

  const form = useForm({
    defaultValues: DEFAULTS,
    validators: {
      onSubmit: ({ value }) => {
        if (!clientValidation) return undefined;
        const fields = validateProbeBody(value);
        return fields ? { fields } : undefined;
      },
    },
    onSubmit: async ({ value, formApi }) => {
      setBanner(null);
      const request = toProbeRequest(value);
      try {
        const result = await probe.mutateAsync({
          probeId: crypto.randomUUID(),
          data: request.body,
          params: request.params,
          headers: request.headers,
        });
        onResult(result);
      } catch (error) {
        if (!isApiError(error)) throw error;
        const { fields, unmapped } = mapServerFieldErrors(error, PROBE_SERVER_FIELD_MAP);
        for (const [name, message] of Object.entries(fields)) {
          formApi.setFieldMeta(name as keyof ProbeFormValues, (prev) => ({
            ...prev,
            errorMap: { ...prev.errorMap, onServer: message },
          }));
        }
        setBanner({
          message: unmapped.length ? unmapped.join('; ') : `${error.message} (${error.code})`,
          reference: error.problem?.traceId,
        });
      }
    },
  });

  const clearServerError = {
    onChange: ({
      fieldApi,
    }: {
      fieldApi: { setMeta: (u: (p: { errorMap: Record<string, unknown> }) => unknown) => void };
    }) =>
      fieldApi.setMeta((prev) => ({
        ...prev,
        errorMap: { ...prev.errorMap, onServer: undefined },
      })),
  };

  const textField = (
    name: 'currency' | 'businessDate' | 'note' | 'label',
    label: string,
    type = 'text',
    hint?: string,
  ) => (
    <form.Field name={name} listeners={clearServerError as never}>
      {(field) => {
        const id = `${baseId}-${name}`;
        const error = errorText(field.state.meta.errors);
        return (
          <FieldShell id={id} label={label} error={error} {...(hint ? { hint } : {})}>
            <Input
              id={id}
              name={name}
              type={type}
              value={field.state.value}
              onBlur={field.handleBlur}
              onChange={(e) => field.handleChange(e.target.value)}
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? `${id}-error` : hint ? `${id}-hint` : undefined}
            />
          </FieldShell>
        );
      }}
    </form.Field>
  );

  const decimalField = (name: 'amount' | 'quantity', label: string) => (
    <form.Field name={name} listeners={clearServerError as never}>
      {(field) => {
        const id = `${baseId}-${name}`;
        const error = errorText(field.state.meta.errors);
        return (
          <FieldShell id={id} label={label} error={error}>
            <MoneyInput
              id={id}
              name={name}
              scale={6}
              value={field.state.value}
              onBlur={field.handleBlur}
              onValueChange={field.handleChange}
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? `${id}-error` : undefined}
            />
          </FieldShell>
        );
      }}
    </form.Field>
  );

  return (
    <Card>
      <CardHeader>
        <CardTitle>Contract probe</CardTitle>
        <CardDescription>
          Sends POST /api/v1/system/contract-probes/{'{probeId}'} with CSRF, query, header and body
          inputs. The server computes amount × quantity with exact decimals.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form
          noValidate
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            void form.handleSubmit();
          }}
        >
          {banner ? (
            <ErrorState
              title="The server rejected the request"
              description={banner.message}
              reference={banner.reference}
            />
          ) : null}
          <div className="grid gap-4 sm:grid-cols-2">
            {decimalField('amount', 'Unit amount')}
            {decimalField('quantity', 'Quantity')}
            {textField('currency', 'Currency', 'text', 'ISO 4217, e.g. PKR')}
            {textField('businessDate', 'Business date', 'date')}
            <form.Field name="scale" listeners={clearServerError as never}>
              {(field) => {
                const id = `${baseId}-scale`;
                const error = errorText(field.state.meta.errors);
                return (
                  <FieldShell id={id} label="Result scale (query)" error={error}>
                    <select
                      id={id}
                      className={SELECT_CLASS}
                      value={field.state.value}
                      onChange={(e) => field.handleChange(e.target.value)}
                    >
                      {['0', '1', '2', '3', '4', '5', '6', '7'].map((s) => (
                        <option key={s} value={s}>
                          {s}
                          {s === '7' ? ' (invalid – server rejects)' : ''}
                        </option>
                      ))}
                    </select>
                  </FieldShell>
                );
              }}
            </form.Field>
            <form.Field name="rounding" listeners={clearServerError as never}>
              {(field) => {
                const id = `${baseId}-rounding`;
                return (
                  <FieldShell
                    id={id}
                    label="Rounding (header)"
                    error={errorText(field.state.meta.errors)}
                  >
                    <select
                      id={id}
                      className={SELECT_CLASS}
                      value={field.state.value}
                      onChange={(e) =>
                        field.handleChange(e.target.value as ProbeFormValues['rounding'])
                      }
                    >
                      {ROUNDING_MODES.map((m) => (
                        <option key={m} value={m}>
                          {m}
                        </option>
                      ))}
                    </select>
                  </FieldShell>
                );
              }}
            </form.Field>
            {textField('note', 'Note (nullable)', 'text', 'Empty is sent as null')}
            {textField('label', 'Label (optional)', 'text', 'Empty is omitted')}
          </div>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={clientValidation}
              onChange={(e) => setClientValidation(e.target.checked)}
            />
            Validate in the browser first (turn off to see server-side contract validation)
          </label>
          <form.Subscribe selector={(s) => s.isSubmitting}>
            {(isSubmitting) => (
              <div>
                <Button type="submit" disabled={isSubmitting}>
                  {isSubmitting ? 'Submitting…' : 'Submit probe'}
                </Button>
              </div>
            )}
          </form.Subscribe>
        </form>
      </CardContent>
    </Card>
  );
}
