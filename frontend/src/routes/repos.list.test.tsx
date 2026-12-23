import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import me from '../../../shared/contracts/mocks/E04/default.json';
import backfilling from '../../../shared/contracts/mocks/E05/backfilling.json';

import { apiBaseUrl } from '@/lib/env';
import { POLL } from '@/lib/query';
import { createAppRouter } from '@/lib/router';
import { server } from '@/mocks/server';
import { testQueryClient } from '@/test/render';
import { LOAD_ROUTES_MS, loadRoutes } from '@/test/routes';

function renderAt(path: string) {
  const router = createAppRouter(testQueryClient(), createMemoryHistory({ initialEntries: [path] }));
  render(<RouterProvider router={router} />);
  return router;
}

const twoInstallations = () =>
  http.get(`${apiBaseUrl}/me`, () =>
    HttpResponse.json({
      ...me.body,
      installations: [
        ...me.body.installations,
        { id: 'inst_01JD8Y3A1B3D', accountLogin: 'acme-labs', accountType: 'organization', repoCount: 1 },
      ],
    }),
  );

beforeAll(() => loadRoutes('/_authed/repos/'), LOAD_ROUTES_MS);

describe('S2 repo list', () => {
  it('rows link to the repo and keep API order', async () => {
    renderAt('/repos');
    const link = await screen.findByRole('link', { name: /team-ragnarok\/storefront/ }, { timeout: 3000 });
    expect(link).toHaveAttribute('href', '/repos/repo_01JD8Y6Q3W');
    const names = screen.getAllByRole('row').slice(1).map((r) => within(r).getAllByRole('link')[0]?.textContent);
    expect(names).toEqual([
      'team-ragnarok/storefront',
      'team-ragnarok/billing-service',
      'team-ragnarok/docs-site',
    ]);
  });

  it('shows the installation filter only with more than one installation, in the URL', async () => {
    renderAt('/repos');
    await screen.findByRole('heading', { name: 'Repositories' });
    await screen.findAllByRole('row', {}, { timeout: 3000 });
    expect(screen.queryByRole('combobox', { name: 'Filter by installation' })).not.toBeInTheDocument();
  });

  it('with two installations the filter selects one and writes ?installationId=', async () => {
    server.use(twoInstallations());
    const router = renderAt('/repos');
    const user = userEvent.setup();
    await user.click(await screen.findByRole('combobox', { name: 'Filter by installation' }, { timeout: 3000 }));
    await user.click(await screen.findByRole('option', { name: 'acme-labs' }));
    await waitFor(() =>
      expect(router.state.location.search).toMatchObject({ installationId: 'inst_01JD8Y3A1B3D' }),
    );
  });

  it('reads ?installationId= and ?q= from the URL on load', async () => {
    server.use(twoInstallations());
    renderAt('/repos?installationId=inst_01JD8Y3A1B3D&q=store');
    expect(await screen.findByRole('combobox', { name: 'Filter by installation' }, { timeout: 3000 })).toHaveTextContent(
      'acme-labs',
    );
    expect(screen.getByRole('searchbox', { name: 'Search repositories' })).toHaveValue('store');
    expect(screen.getByRole('searchbox', { name: 'Search repositories' })).toHaveAttribute('maxlength', '200');
  });
});

describe('S2 backfill polling', () => {
  beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }));
  afterEach(() => vi.useRealTimers());

  it('updates progress and the live announcement without a reload', async () => {
    let calls = 0;
    const page = (progress: number) => ({
      ...backfilling.body,
      data: backfilling.body.data.map((r, i) =>
        i === 0 ? { ...r, backfill: { ...r.backfill, progress } } : r,
      ),
    });
    server.use(
      http.get(`${apiBaseUrl}/repos`, () => HttpResponse.json(page(calls++ === 0 ? 0.4 : 0.7))),
    );
    renderAt('/repos');
    expect(await screen.findByText(/Indexing history… 40%/, {}, { timeout: 3000 })).toBeInTheDocument();
    expect(screen.getByText('Indexing history for 2 repositories')).toBeInTheDocument();

    await vi.advanceTimersByTimeAsync(POLL.repos + 500);
    expect(await screen.findByText(/Indexing history… 70%/, {}, { timeout: 3000 })).toBeInTheDocument();
    expect(calls).toBeGreaterThanOrEqual(2);
    expect(screen.queryByText(/Indexing history… 40%/)).not.toBeInTheDocument();
  });
});
