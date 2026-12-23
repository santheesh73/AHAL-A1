import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import defaults from '../../../shared/contracts/mocks/E08/default.json';
import mixed from '../../../shared/contracts/mocks/E08/mixed-status.json';

import { apiBaseUrl } from '@/lib/env';
import { POLL } from '@/lib/query';
import { createAppRouter } from '@/lib/router';
import { server } from '@/mocks/server';
import { testQueryClient } from '@/test/render';
import { LOAD_ROUTES_MS, loadRoutes } from '@/test/routes';

const REPO = 'repo_01JD8Y6Q3W';

function renderAt(path: string) {
  const router = createAppRouter(
    testQueryClient(),
    createMemoryHistory({ initialEntries: [path] }),
  );
  render(<RouterProvider router={router} />);
  return router;
}

beforeAll(() => loadRoutes('/_authed/repos/$repoId/prs/'), LOAD_ROUTES_MS);

describe('S4 PR list', () => {
  it('rows are real links to the PR in API order', async () => {
    renderAt(`/repos/${REPO}/prs`);
    const first = await screen.findByRole('link', { name: /#482 / }, { timeout: 3000 });
    expect(first).toHaveAttribute('href', `/repos/${REPO}/prs/482`);
    const numbers = screen
      .getAllByRole('row')
      .slice(1)
      .map((r) => within(r).getAllByRole('link')[0]?.textContent?.match(/#\d+/)?.[0]);
    expect(numbers).toEqual(defaults.body.data.map((pr) => `#${pr.number}`));
  });

  it('band, status and sort toggles write the URL (comma list in contract order)', async () => {
    const router = renderAt(`/repos/${REPO}/prs`);
    const user = userEvent.setup();
    await screen.findByRole('link', { name: /#482 / }, { timeout: 3000 });
    const risk = screen.getByRole('group', { name: 'Risk' });
    await user.click(within(risk).getByRole('button', { name: 'High' }));
    await user.click(within(risk).getByRole('button', { name: 'Low' }));
    await waitFor(() => expect(router.state.location.search).toMatchObject({ band: 'low,high' }));
    await user.click(
      within(screen.getByRole('group', { name: 'Analysis' })).getByRole('button', {
        name: 'Failed',
      }),
    );
    await user.click(
      within(screen.getByRole('group', { name: 'Sort by' })).getByRole('button', {
        name: 'Highest risk',
      }),
    );
    await waitFor(() =>
      expect(router.state.location.search).toMatchObject({
        status: 'failed',
        sort: 'risk',
        band: 'low,high',
      }),
    );
    // Toggling off removes the key.
    await user.click(within(risk).getByRole('button', { name: 'High' }));
    await user.click(within(risk).getByRole('button', { name: 'Low' }));
    await waitFor(() => expect(router.state.location.search).not.toHaveProperty('band'));
  });

  it('reads filters from the URL on load and sends them to E08', async () => {
    const seen: string[] = [];
    server.events.on('request:start', ({ request }) => {
      const u = new URL(request.url);
      if (u.pathname.endsWith(`/repos/${REPO}/prs`)) seen.push(u.search);
    });
    renderAt(`/repos/${REPO}/prs?state=all&band=high&status=completed,partial&q=price&sort=risk`);
    await screen.findByRole('heading', { name: 'Pull requests' });
    expect(screen.getByRole('searchbox', { name: 'Search pull requests' })).toHaveValue('price');
    expect(screen.getByRole('searchbox', { name: 'Search pull requests' })).toHaveAttribute('maxlength', '200');
    expect(
      within(screen.getByRole('group', { name: 'Risk' })).getByRole('button', { name: 'High' }),
    ).toHaveAttribute('aria-pressed', 'true');
    expect(
      within(screen.getByRole('group', { name: 'State' })).getByRole('button', { name: 'All' }),
    ).toHaveAttribute('aria-pressed', 'true');
    await waitFor(() => expect(seen.length).toBeGreaterThan(0), { timeout: 3000 });
    const params = new URLSearchParams(seen[0]);
    expect(Object.fromEntries(params)).toMatchObject({
      state: 'all',
      band: 'high',
      status: 'completed,partial',
      q: 'price',
      sort: 'risk',
    });
  });

  it('search is debounced into ?q=', async () => {
    const router = renderAt(`/repos/${REPO}/prs`);
    const user = userEvent.setup();
    await user.type(await screen.findByRole('searchbox', { name: 'Search pull requests' }), 'inv');
    expect(router.state.location.search).not.toHaveProperty('q');
    await waitFor(() => expect(router.state.location.search).toMatchObject({ q: 'inv' }), {
      timeout: 2000,
    });
  });
});

describe('S4 polling', () => {
  beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }));
  afterEach(() => vi.useRealTimers());

  it('a queued row turns into its result without a reload', async () => {
    let calls = 0;
    const queued = mixed.body.data.find((p) => p.latestAnalysis?.status === 'queued')!;
    const done = {
      ...queued,
      latestAnalysis: {
        ...queued.latestAnalysis,
        status: 'completed',
        score: 41,
        band: 'medium',
        calibrated: true,
      },
    };
    server.use(
      http.get(`${apiBaseUrl}/repos/${REPO}/prs`, () =>
        HttpResponse.json({ data: [calls++ === 0 ? queued : done], nextCursor: null }),
      ),
    );
    renderAt(`/repos/${REPO}/prs`);
    expect(
      await screen.findByText('Analysing 1 pull request', {}, { timeout: 3000 }),
    ).toBeInTheDocument();
    const table = screen.getByRole('table');
    expect(within(table).getAllByText('Queued').length).toBeGreaterThan(0);

    await vi.advanceTimersByTimeAsync(POLL.prs + 500);
    expect((await screen.findAllByText('41', {}, { timeout: 3000 })).length).toBeGreaterThan(0);
    expect(within(screen.getByRole('table')).queryByText('Queued')).not.toBeInTheDocument();
    expect(calls).toBeGreaterThanOrEqual(2);
  });
});

describe('S4 PR list virtualisation (F6)', () => {
  it('after "Load more" past 200 rows renders a window with the full row count, in API order', async () => {
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(61);
    const base = defaults.body.data[0]!;
    const page = (from: number, n: number, next: string | null) => ({
      data: Array.from({ length: n }, (_, i) => ({
        ...base,
        id: `pr_${from + i}`,
        number: 10_000 - from - i,
      })),
      nextCursor: next,
    });
    server.use(
      http.get(`${apiBaseUrl}/repos/${REPO}/prs`, ({ request }) =>
        HttpResponse.json(
          new URL(request.url).searchParams.get('cursor')
            ? page(150, 100, null)
            : page(0, 150, 'c1'),
        ),
      ),
    );
    renderAt(`/repos/${REPO}/prs`);
    await screen.findByRole('link', { name: /#10000 / }, { timeout: 3000 });
    expect(screen.getAllByRole('table')[0]).not.toHaveAttribute('aria-rowcount');
    await userEvent.click(screen.getByRole('button', { name: 'Load more' }));
    await waitFor(() =>
      expect(screen.getAllByRole('table')[0]).toHaveAttribute('aria-rowcount', '251'),
    );
    const links = screen.getAllByRole('link', { name: /^#\d+ / });
    expect(links.length).toBeLessThan(100);
    expect(links[0]).toHaveAccessibleName(/^#10000 /);
    vi.restoreAllMocks();
  });
});
