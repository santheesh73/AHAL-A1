import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import { render, screen } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import prFixture from '../../../shared/contracts/mocks/E09/default.json';
import reportFixture from '../../../shared/contracts/mocks/E10/high.json';

import { apiBaseUrl } from '@/lib/env';
import { createAppRouter } from '@/lib/router';
import { server } from '@/mocks/server';
import { testQueryClient } from '@/test/render';
import { LOAD_ROUTES_MS, loadRoutes } from '@/test/routes';

/** New enum values are non-breaking (Contract.md §1): the page shows them as they are. */
const REPO = 'repo_01JD8Y6Q3W';
const PRED = reportFixture.body.id;

function renderRoute(path: string) {
  const router = createAppRouter(testQueryClient(), createMemoryHistory({ initialEntries: [path] }));
  render(<RouterProvider router={router} />);
}

beforeAll(
  () =>
    loadRoutes(
      '/_authed/repos/$repoId/prs/$prNumber',
      '/_authed/predictions/$predictionId',
    ),
  LOAD_ROUTES_MS,
);

describe('enum values newer than this build', () => {
  it('an unknown analysis status does not crash the PR page', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { pullRequest, predictions } = prFixture.body;
    server.use(
      http.get(`${apiBaseUrl}/repos/${REPO}/prs/482`, () =>
        HttpResponse.json({
          pullRequest: { ...pullRequest, latestAnalysis: { ...pullRequest.latestAnalysis, status: 'cancelled' } },
          predictions: predictions.map((p) => ({ ...p, status: 'cancelled' })),
        }),
      ),
    );
    renderRoute(`/repos/${REPO}/prs/482`);
    expect((await screen.findAllByText('cancelled', {}, { timeout: 3000 })).length).toBeGreaterThan(1);
    expect(screen.queryByText('Something went wrong')).not.toBeInTheDocument();
    expect(consoleError).not.toHaveBeenCalled();
  });

  it('unknown report values show their raw text instead of a blank', async () => {
    const [first, ...rest] = reportFixture.body.items;
    server.use(
      http.get(`${apiBaseUrl}/predictions/${PRED}`, () =>
        HttpResponse.json({
          ...reportFixture.body,
          tier: 'new_tier',
          items: [{ ...first, kind: 'new_kind', source: 'NEW_SOURCE' }, ...rest],
        }),
      ),
    );
    renderRoute(`/predictions/${PRED}`);
    expect((await screen.findAllByText(/new_kind/, {}, { timeout: 3000 })).length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: 'NEW_SOURCE' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'new_tier' })).toBeInTheDocument();
  });
});
