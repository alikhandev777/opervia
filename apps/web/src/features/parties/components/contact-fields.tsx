import { FormField, Input, NativeSelect, Textarea } from '@erp/ui';
import { countryOptions } from '../../../shared/countries.ts';

const countries = countryOptions();

export interface ContactDraft {
  name: string;
  legalName: string;
  taxRegistrationNo: string;
  email: string;
  phone: string;
  addressLine1: string;
  addressLine2: string;
  city: string;
  country: string;
  notes: string;
}

export const EMPTY_CONTACT: ContactDraft = {
  name: '',
  legalName: '',
  taxRegistrationNo: '',
  email: '',
  phone: '',
  addressLine1: '',
  addressLine2: '',
  city: '',
  country: '',
  notes: '',
};

const nul = (v: string) => (v.trim() === '' ? null : v.trim());

export const contactFrom = (p: Partial<Record<keyof ContactDraft, string | null>>): ContactDraft =>
  Object.fromEntries(
    Object.keys(EMPTY_CONTACT).map((k) => [k, p[k as keyof ContactDraft] ?? '']),
  ) as unknown as ContactDraft;

export const contactPayload = (d: ContactDraft) => ({
  name: d.name.trim(),
  legalName: nul(d.legalName),
  taxRegistrationNo: nul(d.taxRegistrationNo),
  email: nul(d.email),
  phone: nul(d.phone),
  addressLine1: nul(d.addressLine1),
  addressLine2: nul(d.addressLine2),
  city: nul(d.city),
  country: nul(d.country.toUpperCase()),
  notes: nul(d.notes),
});

export function ContactFields({
  value,
  onChange,
}: {
  value: ContactDraft;
  onChange: (v: ContactDraft) => void;
}) {
  const field = (
    key: keyof ContactDraft,
    label: string,
    extra: { className?: string; hint?: string; type?: string } = {},
  ) => (
    <FormField
      label={label}
      {...(extra.className ? { className: extra.className } : {})}
      {...(extra.hint ? { hint: extra.hint } : {})}
    >
      {(c) => (
        <Input
          {...c}
          type={extra.type ?? 'text'}
          value={value[key]}
          onChange={(e) => onChange({ ...value, [key]: e.target.value })}
        />
      )}
    </FormField>
  );
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {field('name', 'Name', { className: 'sm:col-span-2' })}
      {field('legalName', 'Legal name')}
      {field('taxRegistrationNo', 'Tax registration no.')}
      {field('phone', 'Phone', { type: 'tel' })}
      {field('email', 'Email', { type: 'email' })}
      {field('addressLine1', 'Address line 1', { className: 'sm:col-span-2' })}
      {field('addressLine2', 'Address line 2', { className: 'sm:col-span-2' })}
      {field('city', 'City')}
      <FormField label="Country">
        {(c) => (
          <NativeSelect
            {...c}
            value={value.country.toUpperCase()}
            onChange={(e) => onChange({ ...value, country: e.target.value })}
          >
            <option value="">Not set</option>
            {/* A stored code missing from the list still shows instead of a blank. */}
            {value.country && !countries.some((o) => o.code === value.country.toUpperCase()) && (
              <option value={value.country.toUpperCase()}>{value.country.toUpperCase()}</option>
            )}
            {countries.map((o) => (
              <option key={o.code} value={o.code}>
                {o.name} ({o.code})
              </option>
            ))}
          </NativeSelect>
        )}
      </FormField>
      <FormField label="Notes" className="sm:col-span-2">
        {(c) => (
          <Textarea
            {...c}
            rows={2}
            value={value.notes}
            onChange={(e) => onChange({ ...value, notes: e.target.value })}
          />
        )}
      </FormField>
    </div>
  );
}
