import type {
  ContractProbeRequest,
  SubmitContractProbeHeaders,
  SubmitContractProbeParams,
} from '@erp/contracts';
import { SubmitContractProbeBody } from '@erp/contracts/zod';

export interface ProbeFormValues {
  amount: string;
  quantity: string;
  currency: string;
  businessDate: string;
  note: string;
  label: string;
  scale: string;
  rounding: 'HALF_UP' | 'HALF_EVEN';
}

export const ROUNDING_MODES = ['HALF_UP', 'HALF_EVEN'] as const;

/** UI form values -> contract request (empty note => null, empty label => omitted). */
export function toProbeRequest(values: ProbeFormValues): {
  body: ContractProbeRequest;
  params: SubmitContractProbeParams;
  headers: SubmitContractProbeHeaders;
} {
  const note = values.note.trim();
  const label = values.label.trim();
  return {
    body: {
      amount: values.amount,
      quantity: values.quantity,
      currency: values.currency.trim().toUpperCase(),
      businessDate: values.businessDate,
      note: note === '' ? null : note,
      ...(label ? { label } : {}),
    },
    params: { scale: Number(values.scale) },
    headers: { 'X-Probe-Rounding': values.rounding },
  };
}

/** Local refinement of generated validation messages (rules stay those of the generated schema). */
const FRIENDLY: Record<string, string> = {
  amount: 'Enter a decimal with at most 14 integer and 6 fraction digits (e.g. 1250.50).',
  quantity: 'Enter a decimal with at most 14 integer and 6 fraction digits (e.g. 2.5).',
  currency: 'Use a three-letter ISO 4217 code, e.g. PKR.',
  businessDate: 'Enter a valid date.',
  note: 'Note must be 200 characters or fewer.',
  label: 'Label must be 1–40 characters.',
};

/** Validates with the generated contract schema; returns field errors keyed by form field. */
export function validateProbeBody(values: ProbeFormValues): Record<string, string> | undefined {
  const result = SubmitContractProbeBody.safeParse(toProbeRequest(values).body);
  if (result.success) return undefined;
  const fields: Record<string, string> = {};
  for (const issue of result.error.issues) {
    const key = String(issue.path[0] ?? 'form');
    fields[key] ??= FRIENDLY[key] ?? issue.message;
  }
  return fields;
}

/** Contract field paths -> form fields, for server Problem Details. */
export const PROBE_SERVER_FIELD_MAP: Record<string, keyof ProbeFormValues> = {
  'body.amount': 'amount',
  'body.quantity': 'quantity',
  'body.currency': 'currency',
  'body.businessDate': 'businessDate',
  'body.note': 'note',
  'body.label': 'label',
  'query.scale': 'scale',
  'header.X-Probe-Rounding': 'rounding',
};
