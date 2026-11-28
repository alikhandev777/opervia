import { configureApiClient, resetCsrfToken } from '@erp/api-client';
import type { QueryClient } from '@tanstack/react-query';
import { readCachedSession } from './session.tsx';

/**
 * Wires the generated client to the app:
 *  - organization/branch scope hints come from the cached server session (the API re-verifies);
 *  - session expiry clears every cached private response and the CSRF token, then calls
 *    `onSessionExpired` (navigation to the login page).
 */
export function setupApiClient(queryClient: QueryClient, onSessionExpired: () => void): void {
  configureApiClient({
    baseUrl: '/api/v1',
    getScope: () => {
      const session = readCachedSession(queryClient);
      return {
        organizationId: session?.activeOrganization?.id ?? null,
        branchId: session?.activeBranch?.id ?? null,
      };
    },
    onUnauthenticated: () => {
      // An anonymous session check or a rejected login has no private cache to expire.
      // Clearing the cache here would cancel the route guard's own pending session query.
      if (!readCachedSession(queryClient)) return;
      resetCsrfToken();
      queryClient.clear();
      onSessionExpired();
    },
  });
}

/** After login, logout or a scope switch: drop all private cached data (spec §3.1.6). */
export function resetClientState(queryClient: QueryClient): void {
  resetCsrfToken();
  queryClient.clear();
}
