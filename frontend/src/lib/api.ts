import type { QueryClient } from '@tanstack/react-query';
import createClient, { type Middleware } from 'openapi-fetch';

import type { MeResponse } from '@ahal/contracts';
import type { paths } from '@ahal/contracts/generated';

import { apiBaseUrl } from './env';
import { ApiError, apiErrorFromResponse, networkError } from './errors';
import { queryKeys } from './query';

/**
 * The only place the app talks HTTP (spec §5.2). Types come from @ahal/contracts; nothing here is
 * hand-written API shape.
 */

const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

let boundQueryClient: QueryClient | null = null;

/** Lets the client read the cached `/me` (CSRF token) and clear the cache on 401. */
export function bindQueryClient(queryClient: QueryClient | null): void {
  boundQueryClient = queryClient;
}

function currentReturnTo(): string {
  const { pathname, search } = window.location;
  return `${pathname}${search}`;
}

function defaultUnauthenticated(): void {
  if (window.location.pathname.startsWith('/login')) return;
  boundQueryClient?.clear();
  window.location.assign(`/login?returnTo=${encodeURIComponent(currentReturnTo())}`);
}

let unauthenticatedHandler: (error: ApiError) => void = defaultUnauthenticated;

/**
 * Replaces the 401 redirect (the router uses client-side navigation; tests use a spy). The handler
 * owns clearing the cache, so it can keep the `/me` error that the login page renders.
 */
export function setUnauthenticatedHandler(handler: ((error: ApiError) => void) | null): void {
  unauthenticatedHandler = handler ?? defaultUnauthenticated;
}

/** The CSRF token from the cached `GET /me`, or '' before it has loaded. */
export function csrfToken(): string {
  return boundQueryClient?.getQueryData<MeResponse>(queryKeys.me())?.csrfToken ?? '';
}

/** Whose data the cache holds, or undefined before `/me` has loaded and after sign-out. */
function cachedUserId(): string | undefined {
  return boundQueryClient?.getQueryData<MeResponse>(queryKeys.me())?.user.id;
}

export const requestMiddleware: Middleware = {
  onRequest({ request }) {
    if (!request.headers.has('X-Request-Id')) {
      request.headers.set('X-Request-Id', crypto.randomUUID());
    }
    if (MUTATING.has(request.method.toUpperCase())) {
      const token = csrfToken();
      if (token) request.headers.set('X-CSRF-Token', token);
    }
    return request;
  },
};

/** A request without an answer for this long ends as `network_error` with `timedOut`. */
export const REQUEST_TIMEOUT_MS = 30_000;

/**
 * `fetch` that gives up after REQUEST_TIMEOUT_MS with a TimeoutError; the caller's own abort stays an
 * AbortError. It waits for the whole body, since a stalled body would fail outside of here, under a name
 * that may differ by browser.
 */
async function fetchInTime(request: Request): Promise<Response> {
  const controller = new AbortController();
  const cancel = () => controller.abort(request.signal.reason);
  if (request.signal.aborted) cancel();
  request.signal.addEventListener('abort', cancel);
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, REQUEST_TIMEOUT_MS);
  try {
    // Looked up on every call, so MSW (browser or node) and test spies that patch fetch see it.
    const response = await globalThis.fetch(request, { signal: controller.signal });
    await response.clone().arrayBuffer();
    return response;
  } catch (cause) {
    throw timedOut ? new DOMException('No answer in time', 'TimeoutError') : cause;
  } finally {
    clearTimeout(timer);
    request.signal.removeEventListener('abort', cancel);
  }
}

export const api = createClient<paths>({
  baseUrl: apiBaseUrl,
  credentials: 'include',
  fetch: fetchInTime,
});
api.use(requestMiddleware);

interface FetchResult<D> {
  data?: D;
  error?: unknown;
  response: Response;
}

export interface CallOptions {
  /** On 401, clear the cache and go to /login (default true). Login page calls turn it off. */
  redirectOn401?: boolean;
}

export interface CallResult<D> {
  data: D;
  response: Response;
}

async function attempt<D>(fn: () => Promise<FetchResult<D>>): Promise<FetchResult<D>> {
  try {
    return await fn();
  } catch (cause) {
    if (cause instanceof Error && cause.name === 'AbortError') throw cause;
    throw networkError(cause);
  }
}

/** Refetches `/me` for a fresh CSRF token. Returns false if that fails too. */
async function refreshSession(): Promise<boolean> {
  if (!boundQueryClient) return false;
  try {
    await boundQueryClient.fetchQuery({
      queryKey: queryKeys.me(),
      queryFn: () => getMe(),
      staleTime: 0,
    });
    return true;
  } catch {
    return false;
  }
}

function handleUnauthenticated(error: ApiError): void {
  unauthenticatedHandler(error);
}

/**
 * Runs one openapi-fetch call and returns its data, or throws an ApiError.
 * - network failures → ApiError `network_error` (status 0)
 * - `403 csrf_failed` → refetch `/me` once, retry once; if `/me` is now another user, the page reloads instead (getMe)
 * - `401` → the unauthenticated handler: clear the cache and redirect to /login?returnTo=… (unless redirectOn401 is false)
 */
export async function call<D>(
  fn: () => Promise<FetchResult<D>>,
  options: CallOptions = {},
): Promise<CallResult<D>> {
  const { redirectOn401 = true } = options;
  // Read before sending: a `/me` refetch can replace the user while this request is in flight.
  const userId = cachedUserId();
  let result = await attempt(fn);
  let error = result.response.ok ? null : apiErrorFromResponse(result.response, result.error);

  if (error?.code === 'csrf_failed') {
    const refreshed = await refreshSession();
    if (userReplaced) return new Promise<never>(() => {}); // the page is reloading
    if (refreshed && (userId === undefined || cachedUserId() === userId)) {
      result = await attempt(fn);
      error = result.response.ok ? null : apiErrorFromResponse(result.response, result.error);
    }
  }

  if (error) {
    if (error.status === 401 && redirectOn401) handleUnauthenticated(error);
    throw error;
  }
  return { data: result.data as D, response: result.response };
}

/** `call` that also returns the response ETag (E10, E15). */
export async function callWithEtag<D>(
  fn: () => Promise<FetchResult<D>>,
  options?: CallOptions,
): Promise<{ data: D; etag: string | null }> {
  const { data, response } = await call(fn, options);
  return { data, etag: response.headers.get('ETag') };
}

let reloadPage = (): void => window.location.reload();
let userReplaced = false;

/** Replaces the page reload after a user switch (jsdom cannot reload). null restores the default. */
export function setReloadHandler(handler: (() => void) | null): void {
  reloadPage = handler ?? (() => window.location.reload());
  userReplaced = false;
}

/** True once the page is reloading for another user: nothing may hold it back (unsaved edits prompt). */
export function isReloadingForNewUser(): boolean {
  return userReplaced;
}

/**
 * E04. Shared by `useMe` and the CSRF refresh. If another tab signed in as someone else (the session
 * cookie is shared), drops everything of the previous user and reloads the page. It then never
 * settles, so the new `/me` does not reach the old page and no write is repeated as the new user.
 */
export async function getMe(options?: CallOptions): Promise<MeResponse> {
  const { data } = await call(() => api.GET('/me'), options);
  const previous = cachedUserId();
  if (previous === undefined || previous === data.user.id) return data;
  userReplaced = true;
  boundQueryClient?.clear();
  reloadPage();
  return new Promise<never>(() => {});
}

/** Full-page navigation target for E01 (the API sets the session cookie and redirects back). */
export function githubLoginUrl(returnTo: string): string {
  const url = new URL(`${apiBaseUrl}/auth/github/login`);
  url.searchParams.set('returnTo', returnTo);
  return url.toString();
}

export { ApiError };
