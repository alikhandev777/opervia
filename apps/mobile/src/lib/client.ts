import { configureApiClient, createNativeTransport, resetCsrfToken } from '@erp/api-client';
import { QueryClient } from '@tanstack/react-query';
import { sessionStore } from './biometrics.ts';
import { fetch as expoFetch } from 'expo/fetch';

export function apiBaseUrl(value: string | undefined, development: boolean) {
  if (!value)
    throw new Error('The server connection is not configured. Contact your administrator.');
  const url = new URL(value);
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname.replace(/\/$/, '') !== '/api/v1'
  )
    throw new Error('The server connection is invalid. Contact your administrator.');
  if (url.protocol !== 'https:' && !(development && url.protocol === 'http:'))
    throw new Error('HTTPS is required outside local development.');
  return url.href.replace(/\/$/, '');
}

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 15_000,
      refetchInterval: 30_000,
      refetchOnWindowFocus: 'always',
      retry: false,
      networkMode: 'always',
    },
    mutations: { retry: false, networkMode: 'always' },
  },
});

export async function connectClient(onUnauthenticated: () => void, restore = true) {
  const baseUrl = apiBaseUrl(process.env.EXPO_PUBLIC_API_URL, __DEV__);
  const transport = createNativeTransport({
    baseUrl,
    fetch: expoFetch as typeof globalThis.fetch,
    store: sessionStore,
  });
  if (restore) await transport.restore();
  resetCsrfToken();
  configureApiClient({ baseUrl, fetch: transport.fetch, getScope: () => ({}), onUnauthenticated });
  return transport;
}
