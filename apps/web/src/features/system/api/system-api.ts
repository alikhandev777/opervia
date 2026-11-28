/**
 * Feature adapters over generated hooks: only cache policy and orchestration live here.
 * Endpoint URLs, types and fetch logic come exclusively from @erp/api-client.
 */
import { useGetSystemStatus, useSubmitContractProbe } from '@erp/api-client';

export function useSystemStatus() {
  return useGetSystemStatus({ query: { refetchInterval: 15_000, staleTime: 5_000 } });
}

export function useContractProbe() {
  return useSubmitContractProbe();
}
