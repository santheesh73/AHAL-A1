import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { toast } from 'sonner';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import meFixture from '../../../shared/contracts/mocks/E04/default.json';
import reportFixture from '../../../shared/contracts/mocks/E10/high.json';
import settingsFixture from '../../../shared/contracts/mocks/E15/default.json';

import { apiBaseUrl } from '@/lib/env';
import { queryKeys } from '@/lib/query';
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

function renderRoute(path: string) {
  const queryClient = testQueryClient();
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

describe('another user signs in from a second tab', () => {
  const returnToTab = () => act(() => void window.dispatchEvent(new Event('visibilitychange')));

  it("replaces the first user's report with the second user's", async () => {
    const reportFor = (prNumber: number) => ({ ...reportFixture.body, prNumber });
    let current = { me: userA, report: reportFor(1111) };
    server.use(
      http.get(url('/me'), () => HttpResponse.json(current.me)),
      http.get(url(`/predictions/${PRED}`), () => HttpResponse.json(current.report)),
    );
    renderRoute(`/predictions/${PRED}`);
    expect(await screen.findByRole('link', { name: 'PR #1111' }, FIRST_LOAD)).toBeInTheDocument();

    current = { me: userB, report: reportFor(2222) };
    returnToTab();
    expect(await screen.findByRole('link', { name: 'PR #2222' }, FIRST_LOAD)).toBeInTheDocument();
    expect(screen.queryByText(/#1111/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Account menu for second-user' })).toBeInTheDocument();
    expect(screen.getByText('You are now signed in as @second-user')).toBeInTheDocument();
  });

  it("discards the first user's unsaved settings edits", async () => {
    let me = userA;
    server.use(http.get(url('/me'), () => HttpResponse.json(me)));
    renderRoute(`/repos/${REPO}/settings`);
    const field = () => screen.findByRole('spinbutton', { name: /threshold/i }, FIRST_LOAD);
    const saved = String(settingsFixture.body.commentThreshold);
    await waitFor(async () => expect(await field()).toHaveDisplayValue(saved), FIRST_LOAD);
    await userEvent.clear(await field());
    await userEvent.type(await field(), '77');
    expect(await field()).toHaveDisplayValue('77');

    me = userB;
    returnToTab();
    await screen.findByRole('button', { name: 'Account menu for second-user' }, FIRST_LOAD);
    await waitFor(async () => expect(await field()).toHaveDisplayValue(saved), FIRST_LOAD);
  });
});
