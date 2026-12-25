/**
 * @erp/api-client — generated fetch functions and TanStack Query hooks for every contract
 * operation, plus the shared transport. Application code never calls fetch directly.
 */
export * from './generated/index.ts';
export { createNativeTransport, type NativeSessionStore } from './native-transport.ts';
export {
  ApiError,
  apiFetch,
  configureApiClient,
  isApiError,
  type ErrorType,
  resetCsrfToken,
  type ApiClientConfig,
  type ApiScope,
} from './mutator.ts';
