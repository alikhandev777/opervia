import { useGetVendor, useListVendors } from '@erp/api-client';
import { Input, SelectMenu } from '@erp/ui';
import { type ReactNode, useState } from 'react';
import { problemMessage } from '../../../shared/forms.ts';

export function ProductVendorField({ value, onChange, disabled, action }: {
  value: string;
  onChange: (id: string) => void;
  disabled?: boolean;
  /** Shown beside the drop-down, e.g. a "+" button that creates a vendor. */
  action?: ReactNode;
}) {
  const [search, setSearch] = useState('');
  const vendors = useListVendors({ status: 'ACTIVE', pageSize: 100, ...(search ? { q: search } : {}) });
  const options = (vendors.data?.items ?? []).map((v) => ({ value: v.id, label: v.name }));
  const missing = !!value && !options.some((option) => option.value === value);
  const selected = useGetVendor(value, { query: { enabled: missing } });
  if (missing && selected.data) options.unshift({ value, label: selected.data.name });
  return (
    <div className="grid content-start gap-2">
      <div className="flex items-end gap-2">
        <div className="min-w-0 flex-1">
          <SelectMenu
            label="Vendor"
            stacked
            value={value || 'none'}
            options={[{ value: 'none', label: 'None' }, ...options]}
            disabled={disabled || vendors.isPending}
            onValueChange={(id) => onChange(id === 'none' ? '' : id)}
          />
        </div>
        {action}
      </div>
      {!disabled && (search || (vendors.data?.total ?? 0) > 100) && (
        <Input aria-label="Search vendors" placeholder="Search vendors" maxLength={100} value={search} onChange={(e) => setSearch(e.target.value)} />
      )}
      {vendors.error && <p role="alert" className="text-sm text-destructive">{problemMessage(vendors.error)}</p>}
    </div>
  );
}
