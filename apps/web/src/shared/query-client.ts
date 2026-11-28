import { isApiError } from '@erp/api-client';
import { hashKey, QueryClient, type QueryKey } from '@tanstack/react-query';
import { readCachedSession, sessionQueryKey } from './session.tsx';

/**
 * Server-state cache. Queries retry only transient failures; mutations are never retried
 * automatically (server idempotency still applies).
 */
export function createQueryClient(): QueryClient {
  const client: QueryClient = new QueryClient({
    defaultOptions: {
      queries: {
        queryKeyHashFn: (key: QueryKey): string => {
          if (key[0] === sessionQueryKey[0]) return hashKey(key);
          const session = readCachedSession(client);
          return hashKey([
            session?.activeOrganization?.id ?? null,
            session?.activeBranch?.id ?? null,
            ...key,
          ]);
        },
        staleTime: 30_000,
        refetchOnWindowFocus: false,
        retry: (failureCount, error) => {
          if (isApiError(error) && error.status >= 400 && error.status < 500) return false;
          return failureCount < 2;
        },
      },
      mutations: { retry: false },
    },
  });
  return client;
}
