import {
  getCurrentSession,
  getGetCurrentSessionQueryKey,
  isApiError,
  useGetCurrentSession,
} from '@erp/api-client';
import type { SessionInfo } from '@erp/contracts';
import type { QueryClient } from '@tanstack/react-query';
import type { ReactNode } from 'react';

export const sessionQueryKey = getGetCurrentSessionQueryKey();

/** Current session (cached). Route guards guarantee it is loaded inside the app layout. */
export function useSession(): SessionInfo | undefined {
  return useGetCurrentSession({ query: { staleTime: 60_000, retry: false } }).data;
}

export function usePermissions(): ReadonlySet<string> {
  const session = useSession();
  return new Set(session?.permissions ?? []);
}

export function useCan(permission: string): boolean {
  return usePermissions().has(permission);
}

/** Renders children only when the active scope grants the permission (UI hint; the API enforces). */
export function Can({
  permission,
  children,
  fallback = null,
}: {
  permission: string;
  children: ReactNode;
  fallback?: ReactNode;
}) {
  return useCan(permission) ? children : fallback;
}

/** Loads the session for route guards; resolves null when not signed in. */
export async function ensureSession(queryClient: QueryClient): Promise<SessionInfo | null> {
  try {
    return await queryClient.ensureQueryData({
      queryKey: sessionQueryKey,
      queryFn: ({ signal }) => getCurrentSession({ signal }),
      staleTime: 60_000,
    });
  } catch (error) {
    if (isApiError(error) && error.status === 401) return null;
    throw error;
  }
}

export function readCachedSession(queryClient: QueryClient): SessionInfo | undefined {
  return queryClient.getQueryData<SessionInfo>(sessionQueryKey);
}

/** Invalidates every cached query whose path starts with one of the prefixes. */
export function invalidatePaths(queryClient: QueryClient, prefixes: string[]) {
  return queryClient.invalidateQueries({
    predicate: (query) => prefixes.some((p) => String(query.queryKey[0] ?? '').startsWith(p)),
  });
}
