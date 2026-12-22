import type { QueryClient } from '@tanstack/react-query';
import createClient, { type Middleware } from 'openapi-fetch';
import { toast } from 'sonner';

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

export const api = createClient<paths>({
  baseUrl: apiBaseUrl,
  credentials: 'include',
  // Looked up on every call, so MSW (browser or node) and test spies that patch fetch see it.
  fetch: (request: Request) => globalThis.fetch(request),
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
    if (cause instanceof DOMException && cause.name === 'AbortError') throw cause;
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
 * - `403 csrf_failed` → refetch `/me` once, retry once; not retried if `/me` is now another user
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

  if (
    error?.code === 'csrf_failed' &&
    (await refreshSession()) &&
    (userId === undefined || cachedUserId() === userId)
  ) {
    result = await attempt(fn);
    error = result.response.ok ? null : apiErrorFromResponse(result.response, result.error);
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

/**
 * Another tab signed in as someone else (the session cookie is shared). Drops the previous user's
 * data and toasts (an Undo toast would act on it) before the new `/me` reaches the UI; the
 * `_authed` layout then remounts the page for the new user.
 */
function dropPreviousUser(next: MeResponse): void {
  const previous = cachedUserId();
  if (previous === undefined || previous === next.user.id) return;
  boundQueryClient?.removeQueries({ predicate: (q) => q.queryKey[0] !== queryKeys.me()[0] });
  toast.dismiss();
  toast.info(`You are now signed in as @${next.user.githubLogin}`);
}

/** E04. Shared by `useMe` and the CSRF refresh. */
export async function getMe(options?: CallOptions): Promise<MeResponse> {
  const { data } = await call(() => api.GET('/me'), options);
  dropPreviousUser(data);
  return data;
}

/** Full-page navigation target for E01 (the API sets the session cookie and redirects back). */
export function githubLoginUrl(returnTo: string): string {
  const url = new URL(`${apiBaseUrl}/auth/github/login`);
  url.searchParams.set('returnTo', returnTo);
  return url.toString();
}

export { ApiError };
