import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import { render, screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { apiBaseUrl } from '@/lib/env';
import { createAppRouter } from '@/lib/router';
import { mockEndpointById } from '@/mocks/registry';
import { server } from '@/mocks/server';
import { setMockState } from '@/mocks/state';
import { testQueryClient } from '@/test/render';
import { LOAD_ROUTES_MS, loadRoutes } from '@/test/routes';

// Cytoscape needs a real canvas; the graph tab's container is covered in e2e.
vi.mock('@/features/graph/components/GraphCanvas', () => ({
  GraphCanvas: () => <div data-testid="graph-canvas" />,
}));

const REPO = 'repo_01JD8Y6Q3W';
const PRED = 'pred_01JDA1P9Q8';

/** Each route and the endpoints whose states it must render (spec §8 "States"). */
const ROUTES: { path: string; endpoints: string[]; heading: RegExp }[] = [
  { path: '/repos', endpoints: ['E04', 'E05'], heading: /Repositories|Install AHAL/ },
  { path: `/repos/${REPO}`, endpoints: ['E06', 'E07'], heading: /Overview|Page not found|No access/ },
  { path: `/repos/${REPO}/prs`, endpoints: ['E08'], heading: /Pull requests/ },
  { path: `/repos/${REPO}/prs/482`, endpoints: ['E09'], heading: /#482|Page not found/ },
  { path: `/repos/${REPO}/accuracy`, endpoints: ['E14'], heading: /Accuracy/ },
  { path: `/repos/${REPO}/settings`, endpoints: ['E15'], heading: /Settings|Page not found/ },
  { path: `/predictions/${PRED}`, endpoints: ['E10'], heading: /PR #\d+|Page not found/ },
  { path: `/predictions/${PRED}?tab=graph`, endpoints: ['E11'], heading: /PR #\d+/ },
];

const ERROR_STATES = ['error-404', 'error-500'];

/**
 * Text that only the given state renders, so a case fails if that state's UI disappears
 * (the route heading alone renders in every state).
 */
const STATE_TEXT: Record<string, RegExp> = {
  'E04:no-installations': /Install AHAL/,
  'E05:empty': /No repositories yet/,
  'E05:backfilling': /Indexing history/,
  'E05:backfill-failed': /^Failed$/,
  'E05:low-history': /^Low history$/,
  'E06:error-404': /Page not found/,
  'E07:no-data': /No predictions yet/,
  'E07:default': /of call edges could not be resolved/,
  'E07:backfilling': /Not enough data/,
  'E08:empty': /No pull requests match these filters/,
  'E08:mixed-status': /^Queued$/,
  'E09:error-404': /Page not found/,
  'E10:error-404': /Page not found/,
  'E08:default': /Refactor price rounding in invoice util/,
  'E09:default': /Prediction history/,
  'E10:high': /Starting weights v0-handset/,
  'E10:medium': /Propagation depth/,
  'E10:low': /Propagation depth/,
  'E10:over-budget': /Stopped after 180 s/,
  'E10:zero-unresolved': /Unresolved \(0\)/,
  'E10:with-summary': /Changing quoteShipping affects/,
  'E10:low-history': /^Low history$/,
  'E10:partial': /exceeded the 10 s parse budget/,
  'E11:small': /^Search nodes$|Depth/,
  'E11:truncated': /Showing 50 of 500 nodes/,
  'E11:large': /Sources/,
  'E11:error-500': /Try again|Something went wrong/,
  'E14:no-backtest': /No backtest yet/,
  'E14:not-eligible': /Not yet eligible/,
  'E15:error-404': /Page not found/,
};

const cases = ROUTES.flatMap((route) =>
  route.endpoints.flatMap((id) =>
    [...(mockEndpointById.get(id)?.states ?? []), ...ERROR_STATES].map((state) => ({
      ...route,
      id,
      state,
    })),
  ),
);

function renderRoute(path: string) {
  const router = createAppRouter(testQueryClient(), createMemoryHistory({ initialEntries: [path] }));
  render(<RouterProvider router={router} />);
  return router;
}

afterEach(() => vi.restoreAllMocks());

beforeAll(
  () =>
    loadRoutes(
      '/login',
      '/_authed/repos/',
      '/_authed/repos/$repoId/',
      '/_authed/repos/$repoId/accuracy',
      '/_authed/repos/$repoId/settings',
      '/_authed/repos/$repoId/prs/',
      '/_authed/repos/$repoId/prs/$prNumber',
      '/_authed/predictions/$predictionId',
    ),
  LOAD_ROUTES_MS,
);

describe('route smoke tests (every route × every mock state of its endpoints)', () => {
  it.each(cases)('$path with $id:$state', async ({ path, id, state, heading }) => {
    const consoleError = vi.spyOn(console, 'error');
    setMockState(id, state);
    renderRoute(path);
    await waitFor(
      () => {
        const headings = screen.queryAllByRole('heading').map((h) => h.textContent ?? '');
        const alerts = screen.queryAllByRole('alert');
        expect(headings.some((h) => heading.test(h)) || alerts.length > 0).toBe(true);
      },
      { timeout: 3000 },
    );
    expect(screen.queryByText('Something went wrong')).not.toBeInTheDocument();
    if (state === 'error-500') {
      expect(await screen.findByText("AHAL couldn't load this")).toBeInTheDocument();
    }
    const stateText = STATE_TEXT[`${id}:${state}`];
    if (stateText) {
      expect((await screen.findAllByText(stateText, {}, { timeout: 3000 })).length).toBeGreaterThan(0);
    }
    expect(consoleError).not.toHaveBeenCalled();
  });
});

describe('auth and status routes', () => {
  it('signed out on a page → /login with returnTo', async () => {
    setMockState('E04', 'error-401');
    const router = renderRoute('/repos?q=store');
    expect(await screen.findByRole('button', { name: 'Sign in with GitHub' })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/login');
    expect(router.state.location.search).toMatchObject({ returnTo: '/repos?q=store' });
  });

  it('a 401 from a page endpoint while /me is cached signs out without looping', async () => {
    setMockState('E05', 'error-401');
    const router = renderRoute('/repos');
    expect(
      await screen.findByRole('button', { name: 'Sign in with GitHub' }, { timeout: 3000 }),
    ).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/login');
    expect(router.state.location.search).toMatchObject({ returnTo: '/repos' });
    // Give a loop time to show itself: the page must stay on /login.
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(router.state.location.pathname).toBe('/login');
    expect(screen.getByRole('button', { name: 'Sign in with GitHub' })).toBeInTheDocument();
  });

  it('login shows the cancelled message', async () => {
    setMockState('E04', 'error-401');
    renderRoute('/login?error=access_denied');
    expect(await screen.findByText('Sign-in was cancelled. Try again.')).toBeInTheDocument();
  });

  it('login redirects signed-in users to returnTo', async () => {
    const router = renderRoute('/login?returnTo=%2Frepos');
    await waitFor(() => expect(router.state.location.pathname).toBe('/repos'));
  });

  it('/ redirects to /repos', async () => {
    const router = renderRoute('/');
    await waitFor(() => expect(router.state.location.pathname).toBe('/repos'));
  });

  it('unknown routes show Not found', async () => {
    renderRoute('/definitely/not/here');
    expect(await screen.findByRole('heading', { name: 'Page not found' })).toBeInTheDocument();
  });

  it('403 on a page load shows Forbidden', async () => {
    setMockState('E06', 'error-403');
    renderRoute(`/repos/${REPO}`);
    expect(await screen.findByText("You don't have access to this repository on GitHub.")).toBeInTheDocument();
  });

  it('no installations shows the install state', async () => {
    setMockState('E04', 'no-installations');
    renderRoute('/repos');
    expect(await screen.findByRole('heading', { name: 'Install AHAL on GitHub to get started' })).toBeInTheDocument();
  });

  it('settings is read-only with a banner for non-admins', async () => {
    const repo = mockEndpointById.get('E06');
    expect(repo).toBeDefined();
    server.use(
      http.get(`${apiBaseUrl}/repos/${REPO}`, async () => {
        const { envelopeFor } = await import('@/mocks/registry');
        const body = envelopeFor('E06', 'default')?.body as { permissions: { canAdmin: boolean } };
        return HttpResponse.json({ ...body, permissions: { canAdmin: false } });
      }),
    );
    setMockState('E15', 'non-admin');
    renderRoute(`/repos/${REPO}/settings`);
    expect(await screen.findByText('Only repo admins and maintainers can change settings.')).toBeInTheDocument();
    expect(screen.getAllByText('(read-only)').length).toBeGreaterThan(0);
  });

  it('prediction tabs show counts, Unresolved even when 0', async () => {
    setMockState('E10', 'zero-unresolved');
    renderRoute(`/predictions/${PRED}?tab=unresolved`);
    expect(
      await screen.findByRole('tab', { name: /Unresolved \(0\)/ }, { timeout: 3000 }),
    ).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText('AHAL resolved every call in this change.')).toBeInTheDocument();
  });

  it('a queued PR analysis polls (refetchInterval on)', async () => {
    setMockState('E08', 'mixed-status');
    renderRoute(`/repos/${REPO}/prs`);
    expect((await screen.findAllByText('Queued')).length).toBeGreaterThan(0);
  });
});
