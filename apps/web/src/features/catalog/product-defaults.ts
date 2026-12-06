import type { ProductTaxBasis } from '@erp/contracts';
import { useState } from 'react';
import { useSession } from '../../shared/session.tsx';

/** Master fields a user can pin so every new product starts with them (plus the tax basis). */
export const DEFAULT_FIELDS = ['categoryId', 'brandId', 'vendorId', 'purchaseTaxGroupId', 'saleTaxGroupId'] as const;
export type ProductDefaults = Partial<Record<(typeof DEFAULT_FIELDS)[number], string>> & { taxBasis?: ProductTaxBasis };

const UUID = /^[0-9a-f-]{36}$/i;

// Browser storage, per user and organization. Only record ids are kept; the server still
// validates every id when the product is saved, so a stale default is refused, not trusted.
function read(key: string): ProductDefaults {
  if (!key) return {};
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(key) ?? '{}');
    if (!raw || typeof raw !== 'object') return {};
    const out: ProductDefaults = {};
    for (const field of DEFAULT_FIELDS) {
      const value = (raw as Record<string, unknown>)[field];
      if (typeof value === 'string' && UUID.test(value)) out[field] = value;
    }
    const basis = (raw as Record<string, unknown>).taxBasis;
    if (basis === 'COST' || basis === 'SALE_PRICE') out.taxBasis = basis;
    return out;
  } catch {
    return {};
  }
}

export function useProductDefaults() {
  const session = useSession();
  const org = session?.activeOrganization?.id;
  const key = org && session?.user.id ? `erp.catalog.product-defaults.${org}.${session.user.id}` : '';
  const [state, setState] = useState(() => ({ key, defaults: read(key) }));
  // Session or organization switch: load that scope's defaults.
  const defaults = state.key === key ? state.defaults : read(key);
  if (state.key !== key) setState({ key, defaults });

  function save(values: Record<(typeof DEFAULT_FIELDS)[number], string> & { taxBasis: ProductTaxBasis }) {
    const next: ProductDefaults = { taxBasis: values.taxBasis };
    for (const field of DEFAULT_FIELDS) if (values[field]) next[field] = values[field];
    if (key) localStorage.setItem(key, JSON.stringify(next));
    setState({ key, defaults: next });
  }
  function clear() {
    if (key) localStorage.removeItem(key);
    setState({ key, defaults: {} });
  }
  return { defaults, hasDefaults: Object.keys(defaults).length > 0, save, clear };
}
