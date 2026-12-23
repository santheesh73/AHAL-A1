import { QueryClient } from '@tanstack/react-query';
import { delay, http, HttpResponse } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  api,
  bindQueryClient,
  call,
  getMe,
  isReloadingForNewUser,
  setReloadHandler,
  setUnauthenticatedHandler,
} from './api';
import { apiBaseUrl } from './env';
import { isApiError } from './errors';
import { queryKeys, shouldRetryQuery } from './query';

import { server } from '@/mocks/server';

const url = (path: string) => `${apiBaseUrl}${path}`;

const problem = (status: number, code: string) =>
  HttpResponse.json(
    { type: 'about:blank', title: code, status, code, detail: code, instance: '/', requestId: 'r' },
    { status, headers: { 'Content-Type': 'application/problem+json' } },
  );

const me = (csrfToken: string, id = 'usr_1') => ({
  user: { id, githubLogin: 'octo', name: null, avatarUrl: 'https://example.com/a.png' },
  installations: [],
  csrfToken,
});

let qc: QueryClient;
const onUnauthenticated = vi.fn();
const reload = vi.fn();

beforeEach(() => {
  qc = new QueryClient();
  qc.setQueryData(queryKeys.me(), me('tok-1'));
  bindQueryClient(qc);
  setUnauthenticatedHandler(onUnauthenticated);
  setReloadHandler(reload);
});
afterEach(() => {
  onUnauthenticated.mockReset();
  reload.mockReset();
  setReloadHandler(null);
  bindQueryClient(null);
  setUnauthenticatedHandler(null);
});

const logout = () =>
  call(() => api.POST('/auth/logout', { params: { header: { 'x-csrf-token': '' } } }));

describe('api middleware', () => {
  it('adds X-Request-Id to every request and X-CSRF-Token to mutations', async () => {
    const seen: Headers[] = [];
    server.use(
      http.get(url('/me'), ({ request }) => {
        seen.push(request.headers);
        return HttpResponse.json(me('tok-1'));
      }),
      http.post(url('/auth/logout'), ({ request }) => {
        seen.push(request.headers);
        return new HttpResponse(null, { status: 204 });
      }),
    );
    await call(() => api.GET('/me'));
    await logout();
    expect(seen[0]?.get('X-Request-Id')).toMatch(/^[0-9a-f-]{36}$/);
    expect(seen[0]?.get('X-CSRF-Token')).toBeNull();
    expect(seen[1]?.get('X-CSRF-Token')).toBe('tok-1');
  });

  it('turns problem+json into ApiError', async () => {
    server.use(http.get(url('/repos/repo_x'), () => problem(404, 'not_found')));
    const error: unknown = await call(() =>
      api.GET('/repos/{repoId}', { params: { path: { repoId: 'repo_x' } } }),
    ).catch((e: unknown) => e);
    expect(isApiError(error) && error.code).toBe('not_found');
  });

  it('on 403 csrf_failed refetches /me once and retries with the new token', async () => {
    const tokens: (string | null)[] = [];
    server.use(
      http.post(url('/auth/logout'), ({ request }) => {
        tokens.push(request.headers.get('X-CSRF-Token'));
        return tokens.length === 1 ? problem(403, 'csrf_failed') : new HttpResponse(null, { status: 204 });
      }),
      http.get(url('/me'), () => HttpResponse.json(me('tok-2'))),
    );
    await logout();
    expect(tokens).toEqual(['tok-1', 'tok-2']);
  });

  it('does not repeat the write when /me is now another user: clears the cache and reloads', async () => {
    let posts = 0;
    qc.setQueryData(['prediction', 'pred_1'], { id: 'pred_1' });
    server.use(
      http.post(url('/auth/logout'), () => {
        posts += 1;
        return problem(403, 'csrf_failed');
      }),
      http.get(url('/me'), () => HttpResponse.json(me('tok-2', 'usr_2'))),
    );
    const settled = vi.fn();
    void logout().finally(settled);
    await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
    await new Promise((r) => setTimeout(r, 50));
    expect(posts).toBe(1);
    expect(settled).not.toHaveBeenCalled();
    expect(isReloadingForNewUser()).toBe(true);
    expect(qc.getQueryCache().getAll()).toEqual([]);
  });

  it('does not repeat the write when the user changed while it was in flight', async () => {
    let posts = 0;
    server.use(
      http.post(url('/auth/logout'), () => {
        posts += 1;
        qc.setQueryData(queryKeys.me(), me('tok-2', 'usr_2'));
        return problem(403, 'csrf_failed');
      }),
      http.get(url('/me'), () => HttpResponse.json(me('tok-2', 'usr_2'))),
    );
    await expect(logout()).rejects.toMatchObject({ code: 'csrf_failed' });
    expect(posts).toBe(1);
  });

  it('keeps the cache when /me returns the same user', async () => {
    qc.setQueryData(['prediction', 'pred_1'], { id: 'pred_1' });
    server.use(http.get(url('/me'), () => HttpResponse.json(me('tok-2'))));
    await getMe();
    expect(qc.getQueryData(['prediction', 'pred_1'])).toEqual({ id: 'pred_1' });
    expect(reload).not.toHaveBeenCalled();
  });

  it('retries a csrf failure only once', async () => {
    let posts = 0;
    server.use(
      http.post(url('/auth/logout'), () => {
        posts += 1;
        return problem(403, 'csrf_failed');
      }),
      http.get(url('/me'), () => HttpResponse.json(me('tok-2'))),
    );
    const error: unknown = await logout().catch((e: unknown) => e);
    expect(isApiError(error) && error.code).toBe('csrf_failed');
    expect(posts).toBe(2);
  });

  it('on 401 calls the unauthenticated handler', async () => {
    server.use(http.get(url('/me'), () => problem(401, 'unauthenticated')));
    await expect(call(() => api.GET('/me'))).rejects.toMatchObject({ status: 401 });
    expect(onUnauthenticated).toHaveBeenCalledTimes(1);
  });

  it('the default 401 handler clears the cache and leaves for /login', async () => {
    setUnauthenticatedHandler(null);
    const assign = vi.fn();
    vi.stubGlobal('location', { ...window.location, pathname: '/repos', search: '?q=a', assign });
    server.use(http.get(url('/me'), () => problem(401, 'unauthenticated')));
    await expect(call(() => api.GET('/me'))).rejects.toMatchObject({ status: 401 });
    expect(qc.getQueryData(queryKeys.me())).toBeUndefined();
    expect(assign).toHaveBeenCalledWith('/login?returnTo=%2Frepos%3Fq%3Da');
    vi.unstubAllGlobals();
  });

  it('does not redirect when redirectOn401 is false', async () => {
    server.use(http.get(url('/me'), () => problem(401, 'unauthenticated')));
    await expect(call(() => api.GET('/me'), { redirectOn401: false })).rejects.toBeTruthy();
    expect(onUnauthenticated).not.toHaveBeenCalled();
  });

  describe('no answer', () => {
    beforeEach(() => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
    });
    afterEach(() => {
      vi.useRealTimers();
    });
    const getRepos = (signal?: AbortSignal) => call(() => api.GET('/repos', { params: { query: {} }, signal }));

    it('ends as a network error after 30 s, and is not retried', async () => {
      server.use(http.get(url('/repos'), () => delay('infinite')));
      const settled = vi.fn();
      const result = getRepos().catch((e: unknown) => e).finally(settled);
      await vi.advanceTimersByTimeAsync(29_000);
      expect(settled).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1500);
      const error = await result;
      expect(error).toMatchObject({ code: 'network_error', timedOut: true });
      expect(shouldRetryQuery(0, error)).toBe(false);
    });

    it('a request cancelled by the caller stays a cancellation', async () => {
      server.use(http.get(url('/repos'), () => delay('infinite')));
      const controller = new AbortController();
      const result = getRepos(controller.signal).catch((e: unknown) => e);
      await vi.advanceTimersByTimeAsync(100);
      controller.abort();
      expect(await result).toMatchObject({ name: 'AbortError' });
    });
  });

  it('maps network failures to network_error', async () => {
    server.use(http.get(url('/me'), () => HttpResponse.error()));
    const error: unknown = await call(() => api.GET('/me')).catch((e: unknown) => e);
    expect(isApiError(error) && error.code).toBe('network_error');
  });
});
