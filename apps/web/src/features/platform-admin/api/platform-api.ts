import { useEndImpersonation, useStartImpersonation } from '@erp/api-client';
import type { PlanModule } from '@erp/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { resetClientState } from '../../../shared/api-client.ts';
import { sessionQueryKey } from '../../../shared/session.tsx';

/**
 * Impersonation replaces the session cookie (and with it the CSRF binding), so every cached
 * query of the previous session is discarded, exactly as on sign-in.
 */
export function useStartImpersonationCommand() {
  const queryClient = useQueryClient();
  return useStartImpersonation({
    mutation: {
      onSuccess: (session) => {
        resetClientState(queryClient);
        queryClient.setQueryData(sessionQueryKey, session);
      },
    },
  });
}

export function useEndImpersonationCommand() {
  const queryClient = useQueryClient();
  return useEndImpersonation({
    mutation: {
      onSuccess: (session) => {
        resetClientState(queryClient);
        queryClient.setQueryData(sessionQueryKey, session);
      },
      // 401: the administrator lost access meanwhile; the session ended either way.
      onError: () => resetClientState(queryClient),
    },
  });
}

export const MODULE_LABELS: Record<PlanModule, string> = {
  catalog: 'Catalog',
  tax: 'Tax',
  parties: 'Customers and vendors',
  inventory: 'Inventory',
  purchasing: 'Purchasing',
  sales: 'Sales',
  pos: 'Point of sale',
  treasury: 'Treasury',
  hr: 'HR',
  payroll: 'Payroll',
  commissions: 'Commissions',
  reports: 'Reports',
};

export const PLAN_MODULE_OPTIONS = Object.keys(MODULE_LABELS) as PlanModule[];

export const limitLabel = (limit: number | null) => (limit === null ? 'Unlimited' : String(limit));
