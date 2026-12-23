import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { delay, http, HttpResponse } from 'msw';
import { toast } from 'sonner';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import meFixture from '../../../shared/contracts/mocks/E04/default.json';
import reportFixture from '../../../shared/contracts/mocks/E10/high.json';
import settingsFixture from '../../../shared/contracts/mocks/E15/default.json';

import { setReloadHandler } from '@/lib/api';
import { apiBaseUrl } from '@/lib/env';
import { createAppQueryClient, queryKeys } from '@/lib/query';
import { createAppRouter } from '@/lib/router';
import { server } from '@/mocks/server';
import { testQueryClient } from '@/test/render';
import { LOAD_ROUTES_MS, loadRoutes } from '@/test/routes';

const REPO = 'repo_01JD8Y6Q3W';
const PRED = reportFixture.body.id;
/** A first render loads the route's chunks, which can take over a second on a busy machine. */
const FIRST_LOAD = { timeout: 3000 };
const url = (path: string) => `${apiBaseUrl}${path}`;
const problem = (status: number, code: string) =>
  HttpResponse.json(
    { type: 'about:blank', title: code, status, code, detail: code, instance: '/', requestId: 'r' },
    { status },
  );

const userA = meFixture.body;
const userB = {
  ...userA,
  user: { ...userA.user, id: 'usr_second', githubLogin: 'second-user', name: 'Second User' },
  csrfToken: 'second-token',
};

function renderRoute(path: string, queryClient = testQueryClient()) {
  const router = createAppRouter(queryClient, createMemoryHistory({ initialEntries: [path] }));
  render(<RouterProvider router={router} />);
  return { router, queryClient };
}

afterEach(() => {
  toast.dismiss();
});

beforeAll(
  () =>
    loadRoutes(
      '/login',
      '/_authed/repos/',
      '/_authed/repos/$repoId/settings',
      '/_authed/predictions/$predictionId',
    ),
  LOAD_ROUTES_MS,
);

describe('log out (E03)', () => {
  const logOut = async () => {
    const view = renderRoute('/repos');
    await userEvent.click(await screen.findByRole('button', { name: /Account menu for/ }, FIRST_LOAD));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Log out' }));
    return view;
  };

  it.each([
    ['500', () => problem(500, 'internal')],
    ['429', () => problem(429, 'rate_limited')],
    ['403 csrf_failed', () => problem(403, 'csrf_failed')],
    ['a network error', () => HttpResponse.error()],
  ])('%s: stays signed in and says so', async (_name, response) => {
    server.use(http.post(url('/auth/logout'), response));
    const { router, queryClient } = await logOut();
    expect(await screen.findByText('Could not sign you out. Try again.')).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/repos');
    expect(queryClient.getQueryData(queryKeys.me())).toBeDefined();
  });

  it.each([
    ['204', () => new HttpResponse(null, { status: 204 })],
    ['401 (already signed out)', () => problem(401, 'unauthenticated')],
  ])('%s: goes to the sign-in page', async (_name, response) => {
    server.use(http.post(url('/auth/logout'), response));
    const { router } = await logOut();
    server.use(http.get(url('/me'), () => problem(401, 'unauthenticated')));
    expect(await screen.findByRole('button', { name: 'Sign in with GitHub' }, FIRST_LOAD)).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/login');
    expect(screen.queryByText('Could not sign you out. Try again.')).not.toBeInTheDocument();
  });
});

describe('a page that was refused', () => {
  it('asks once, not again as the page mounts; reopened later, it asks again', async () => {
    let asked = 0;
    server.use(
      http.get(url('/predictions/:id'), () => {
        asked += 1;
        return problem(404, 'not_found');
      }),
    );
    const { router } = renderRoute('/predictions/pred_01JDA1P9Q8', createAppQueryClient());
    expect(await screen.findByText('Page not found', {}, FIRST_LOAD)).toBeInTheDocument();
    await new Promise((r) => setTimeout(r, 100));
    expect(asked).toBe(1);
    await act(() => router.navigate({ to: '/repos', search: { q: undefined, installationId: undefined } }));
    await screen.findByRole('searchbox', { name: 'Search repositories' }, FIRST_LOAD);
    await act(() => router.navigate({ to: '/predictions/$predictionId', params: { predictionId: 'pred_01JDA1P9Q8' } }));
    await waitFor(() => expect(asked).toBe(2));
  });
});

describe('log out without an answer in time', () => {
  it.each([
    ['the session is gone', 401, 'Sign in with GitHub'],
    ['still signed in', 200, 'Could not sign you out. Try again.'],
  ])('asks /me: %s', async (_name, status, text) => {
    let answered = false;
    server.use(
      http.post(url('/auth/logout'), () => {
        answered = true;
        return delay('infinite');
      }),
      http.get(url('/me'), () => (answered && status === 401 ? problem(401, 'unauthenticated') : HttpResponse.json(userA))),
    );
    const { router } = renderRoute('/repos');
    await userEvent.click(await screen.findByRole('button', { name: /Account menu for/ }, FIRST_LOAD));
    const item = await screen.findByRole('menuitem', { name: 'Log out' });
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      fireEvent.click(item);
      await act(() => vi.advanceTimersByTimeAsync(30_500));
      expect(await screen.findByText(text, {}, FIRST_LOAD)).toBeInTheDocument();
      expect(router.state.location.pathname).toBe(status === 401 ? '/login' : '/repos');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('another user signs in from a second tab', () => {
  const reload = vi.fn();
  beforeEach(() => {
    reload.mockClear();
    setReloadHandler(reload);
  });
  afterEach(() => setReloadHandler(null));
  const returnToTab = () => act(() => void window.dispatchEvent(new Event('visibilitychange')));

  it('a background refetch of /me clears the cache and reloads the page', async () => {
    let me = userA;
    server.use(http.get(url('/me'), () => HttpResponse.json(me)));
    const { queryClient } = renderRoute(`/predictions/${PRED}`);
    const clear = vi.spyOn(queryClient, 'clear');
    await screen.findByRole('link', { name: `PR #${reportFixture.body.prNumber}` }, FIRST_LOAD);

    me = userB;
    returnToTab();
    await waitFor(() => expect(reload).toHaveBeenCalledOnce());
    expect(clear).toHaveBeenCalledOnce();
  });

  it('the same user coming back does not reload', async () => {
    let requests = 0;
    server.use(
      http.get(url('/me'), () => {
        requests += 1;
        return HttpResponse.json({ ...userA, csrfToken: `token-${requests}` });
      }),
    );
    const { queryClient } = renderRoute('/repos');
    await screen.findByRole('button', { name: /Account menu for/ }, FIRST_LOAD);
    returnToTab();
    await waitFor(() => expect(requests).toBe(2));
    await waitFor(() => expect(queryClient.getQueryData(queryKeys.me())).toMatchObject({ csrfToken: 'token-2' }));
    expect(reload).not.toHaveBeenCalled();
  });

  it('a save is sent once, never as the new user', async () => {
    let me = userA;
    let patches = 0;
    server.use(
      http.get(url('/me'), () => HttpResponse.json(me)),
      http.patch(url(`/repos/${REPO}/settings`), () => {
        patches += 1;
        return problem(403, 'csrf_failed');
      }),
    );
    renderRoute(`/repos/${REPO}/settings`);
    const field = await screen.findByRole('spinbutton', { name: /threshold/i }, FIRST_LOAD);
    const saved = String(settingsFixture.body.commentThreshold);
    await waitFor(() => expect(field).toHaveDisplayValue(saved), FIRST_LOAD);
    await userEvent.clear(field);
    await userEvent.type(field, '77');
    me = userB;
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(reload).toHaveBeenCalledOnce());
    expect(patches).toBe(1);
    expect(screen.queryByText(/session changed/)).not.toBeInTheDocument();
  });
});
