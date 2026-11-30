/**
 * The single HTTP transport for every generated operation (spec §3.1.6, §4.4).
 *
 * - Same-origin credentialed requests (HttpOnly cookies are sent by the browser).
 * - State-changing requests carry the X-CSRF-Token header; the token is fetched once from the
 *   generated `getCsrfToken` operation and cached in memory (never in storage).
 * - Optional organization/branch scope hints; the server always re-verifies them.
 * - RFC 9457 Problem Details become a typed ApiError. 401 triggers the session-expiry callback.
 * - Mutations are never retried automatically, with one exception: a 403 CSRF_INVALID is rejected
 *   by a guard before any handler runs, so it is retried once with a fresh token.
 */
import type { ProblemDetails } from '@erp/contracts';

export interface ApiScope {
  organizationId?: string | null;
  branchId?: string | null;
}

export interface ApiClientConfig {
  /** Base URL of the versioned API; same-origin `/api/v1` by default. */
  baseUrl: string;
  fetch: typeof fetch;
  getScope: () => ApiScope;
  onUnauthenticated: (error: ApiError) => void;
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

let config: ApiClientConfig = {
  baseUrl: '/api/v1',
  fetch: (...args) => globalThis.fetch(...args),
  getScope: () => ({}),
  onUnauthenticated: () => undefined,
};

export function configureApiClient(partial: Partial<ApiClientConfig>): void {
  config = { ...config, ...partial };
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly problem: ProblemDetails | null;

  constructor(status: number, problem: ProblemDetails | null) {
    super(problem?.detail ?? problem?.title ?? `Request failed with status ${status}`);
    this.name = 'ApiError';
    this.status = status;
    this.code = problem?.code ?? (status === 0 ? 'NETWORK_ERROR' : `HTTP_${status}`);
    this.problem = problem;
  }

  get fieldErrors(): NonNullable<ProblemDetails['fieldErrors']> {
    return this.problem?.fieldErrors ?? [];
  }
}

/**
 * Orval convention: generated hooks type their errors as `ErrorType<DocumentedProblem>`, which
 * is what this mutator actually throws (documented Problem Details arrive in `problem`).
 */
export type ErrorType<TProblem = ProblemDetails> = ApiError & { readonly problem: TProblem | null };

export function isApiError(error: unknown): error is ApiError {
  return error instanceof ApiError;
}

let csrfToken: string | null = null;
let csrfRequest: Promise<string> | null = null;

/** Forget the cached CSRF token (call on logout or session change). */
export function resetCsrfToken(): void {
  csrfToken = null;
  csrfRequest = null;
}

async function ensureCsrfToken(signal?: AbortSignal | null): Promise<string> {
  if (csrfToken) return csrfToken;
  csrfRequest ??= (async () => {
    // Lazy import keeps the generated module graph acyclic at load time.
    const { getCsrfToken } = await import('./generated/auth/auth.ts');
    const result = await getCsrfToken(signal ? { signal } : undefined);
    csrfToken = result.token;
    return result.token;
  })().finally(() => {
    csrfRequest = null;
  });
  return csrfRequest;
}

async function readProblem(response: Response): Promise<ProblemDetails | null> {
  const type = response.headers.get('content-type') ?? '';
  if (!type.includes('json')) return null;
  try {
    const body = (await response.json()) as Partial<ProblemDetails>;
    return typeof body?.code === 'string' && typeof body.status === 'number'
      ? (body as ProblemDetails)
      : null;
  } catch {
    return null;
  }
}

async function send(
  url: string,
  init: RequestInit,
  method: string,
  attempt: number,
  scope: ApiScope,
): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set('Accept', 'application/json');
  if (scope.organizationId) headers.set('X-Organization-Id', scope.organizationId);
  if (scope.organizationId || scope.branchId) headers.set('X-Branch-Id', scope.branchId ?? '');
  const unsafe = !SAFE_METHODS.has(method);
  if (unsafe) headers.set('X-CSRF-Token', await ensureCsrfToken(init.signal));

  let response: Response;
  try {
    response = await config.fetch(`${config.baseUrl}${url}`, {
      ...init,
      method,
      headers,
      credentials: 'same-origin',
    });
  } catch (error) {
    if ((error as Error)?.name === 'AbortError') throw error;
    throw new ApiError(0, null);
  }

  if (unsafe && response.status === 403 && attempt === 0) {
    const problem = await readProblem(response.clone());
    if (problem?.code === 'CSRF_INVALID') {
      resetCsrfToken();
      return send(url, init, method, attempt + 1, scope);
    }
  }
  return response;
}

/** Orval mutator: every generated fetch function and hook calls this. */
export async function apiFetch<T>(url: string, init: RequestInit = {}): Promise<T> {
  const method = (init.method ?? 'GET').toUpperCase();
  const response = await send(url, init, method, 0, config.getScope());
  if (!response.ok) {
    const error = new ApiError(response.status, await readProblem(response));
    if (response.status === 401) config.onUnauthenticated(error);
    throw error;
  }
  if (response.status === 204 || response.headers.get('content-length') === '0') {
    return undefined as T;
  }
  // Non-JSON contract responses (e.g. text/csv report exports) are returned as text.
  if ((response.headers.get('content-type') ?? '').startsWith('text/'))
    return (await response.text()) as T;
  return (await response.json()) as T;
}
