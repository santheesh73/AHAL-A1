import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { beforeAll, describe, expect, it } from 'vitest';

import repo from '../../../shared/contracts/mocks/E06/default.json';

import { apiBaseUrl } from '@/lib/env';
import { queryKeys } from '@/lib/query';
import { createAppRouter } from '@/lib/router';
import { server } from '@/mocks/server';
import { testQueryClient } from '@/test/render';
import { LOAD_ROUTES_MS, loadRoutes } from '@/test/routes';

function renderAt(path: string) {
  const queryClient = testQueryClient();
  const router = createAppRouter(queryClient, createMemoryHistory({ initialEntries: [path] }));
  render(<RouterProvider router={router} />);
  return queryClient;
}

beforeAll(() => loadRoutes('/_authed/repos/$repoId/'), LOAD_ROUTES_MS);

describe('shell', () => {
  it('names the repo switcher from E06 even when E05 does not list the repo', async () => {
    server.use(http.get(`${apiBaseUrl}/repos`, () => HttpResponse.json({ data: [], nextCursor: null })));
    renderAt(`/repos/${repo.body.id}`);
    expect(
      await screen.findByRole('combobox', { name: `Repository: ${repo.body.fullName}` }, { timeout: 3000 }),
    ).toBeInTheDocument();
  });

  it('says in the header area when the repository cannot be refreshed, and keeps the page', async () => {
    let failing = false;
    server.use(
      http.get(`${apiBaseUrl}/repos/${repo.body.id}`, () =>
        failing ? HttpResponse.json({}, { status: 500 }) : HttpResponse.json(repo.body),
      ),
    );
    const queryClient = renderAt(`/repos/${repo.body.id}`);
    await screen.findByRole('heading', { name: repo.body.fullName }, { timeout: 3000 });
    failing = true;
    await queryClient.refetchQueries({ queryKey: queryKeys.repo(repo.body.id) });
    expect(await screen.findByText(/Couldn't refresh the repository's details\./)).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: repo.body.fullName })).toBeInTheDocument();
    failing = false;
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(screen.queryByText(/Couldn't refresh/)).not.toBeInTheDocument());
  });

  it('announces backfill progress in the repo header for screen readers', async () => {
    server.use(
      http.get(`${apiBaseUrl}/repos/${repo.body.id}`, () =>
        HttpResponse.json({
          ...repo.body,
          backfill: { ...repo.body.backfill, status: 'running', progress: 0.42, completedAt: null },
        }),
      ),
    );
    renderAt(`/repos/${repo.body.id}`);
    expect(await screen.findByText('Indexing history, 42%', {}, { timeout: 3000 })).toBeInTheDocument();
    expect(await screen.findByText('Still indexing history: numbers are partial.')).toBeInTheDocument();
  });

  it('does not say "still indexing" when the history import failed', async () => {
    server.use(
      http.get(`${apiBaseUrl}/repos/${repo.body.id}`, () =>
        HttpResponse.json({ ...repo.body, backfill: { ...repo.body.backfill, status: 'failed', progress: 0.3 } }),
      ),
    );
    renderAt(`/repos/${repo.body.id}`);
    expect(await screen.findByText('History import failed', {}, { timeout: 3000 })).toBeInTheDocument();
    expect(screen.queryByText('Still indexing history: numbers are partial.')).not.toBeInTheDocument();
  });
});
