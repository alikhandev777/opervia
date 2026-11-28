import { useListAccounts, useListFiscalYears } from '@erp/api-client';
import type { Account } from '@erp/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { useMemo } from 'react';
import { invalidatePaths } from '../../../shared/session.tsx';

/** Every cache path whose data changes when the ledger changes. */
const LEDGER_PATHS = [
  '/journal-entries',
  '/reports',
  '/audit-events',
  '/fiscal-years',
  '/accounts',
  '/account-mappings',
];

export function useInvalidateLedger() {
  const queryClient = useQueryClient();
  return () => invalidatePaths(queryClient, LEDGER_PATHS);
}

/** Active accounts for pickers (Phase 1 charts are small; the API caps a page at 200). */
export function useAccountOptions() {
  const query = useListAccounts(
    { status: 'ACTIVE', pageSize: 200 },
    { query: { staleTime: 60_000 } },
  );
  return useMemo(() => {
    const all: Account[] = query.data?.items ?? [];
    return {
      all,
      postable: all.filter((a) => a.isPosting && !a.isControl),
      headers: all.filter((a) => !a.isPosting),
      byId: new Map(all.map((a) => [a.id, a])),
      isPending: query.isPending,
    };
  }, [query.data, query.isPending]);
}

export function useFiscalYears() {
  return useListFiscalYears({ pageSize: 20 });
}
