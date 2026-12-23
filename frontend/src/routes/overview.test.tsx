import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { beforeAll, describe, expect, it } from 'vitest';

import accuracy from '../../../shared/contracts/mocks/E14/default.json';

import { apiBaseUrl } from '@/lib/env';
import { createAppRouter } from '@/lib/router';
import { server } from '@/mocks/server';
import { testQueryClient } from '@/test/render';
import { LOAD_ROUTES_MS, loadRoutes } from '@/test/routes';

beforeAll(() => loadRoutes('/_authed/repos/$repoId/'), LOAD_ROUTES_MS);

describe('S3 window selector', () => {
  it('refetches only E07 and writes ?window=', async () => {
    const router = createAppRouter(
      testQueryClient(),
      createMemoryHistory({ initialEntries: ['/repos/repo_01JD8Y6Q3W'] }),
    );
    render(<RouterProvider router={router} />);
    await screen.findByText(/of call edges could not be resolved/, {}, { timeout: 3000 });

    const seen: string[] = [];
    const record = ({ request }: { request: Request }) => {
      const url = new URL(request.url);
      seen.push(`${request.method} ${url.pathname}${url.search}`);
    };
    server.events.on('request:start', record);
    try {
      await userEvent.click(screen.getByRole('button', { name: '90d' }));
      await waitFor(() => expect(router.state.location.search).toMatchObject({ window: '90d' }));
      await waitFor(() => expect(seen.length).toBeGreaterThan(0), { timeout: 3000 });
      // Let any stray refetch show itself.
      await new Promise((resolve) => setTimeout(resolve, 300));
    } finally {
      server.events.removeListener('request:start', record);
    }
    expect(seen).toEqual(['GET /api/v1/repos/repo_01JD8Y6Q3W/overview?window=90d']);
    expect(screen.getByRole('button', { name: '90d' })).toHaveAttribute('aria-pressed', 'true');
  });
});

const REPO = 'repo_01JD8Y6Q3W';
function renderOverview() {
  const router = createAppRouter(
    testQueryClient(),
    createMemoryHistory({ initialEntries: [`/repos/${REPO}`] }),
  );
  render(<RouterProvider router={router} />);
}

describe('S3 trends over time (F6)', () => {
  it('shows weekly dismissal and UNRESOLVED rates from E14 in API order, null weeks as —', async () => {
    renderOverview();
    const trends = await screen.findByRole(
      'region',
      { name: 'Trends over time' },
      { timeout: 3000 },
    );
    const dismissal = await within(trends).findByRole(
      'region',
      { name: 'Dismissal rate' },
      { timeout: 3000 },
    );
    await userEvent.click(within(dismissal).getByRole('button', { name: 'View as table' }));
    const rows = within(within(dismissal).getByRole('table')).getAllByRole('row').slice(1);
    const weeks = accuracy.body.live.dismissalRateByWeek;
    expect(rows).toHaveLength(weeks.length);
    weeks.forEach((w, i) => {
      expect(rows[i]?.querySelector('time')).toHaveAttribute('dateTime', w.weekStart);
      if (w.rate === null) expect(rows[i]).toHaveTextContent('—');
    });
    expect(within(trends).getByRole('region', { name: 'UNRESOLVED rate' })).toBeInTheDocument();
  });

  it('says so when every week lacks data, and keeps the weeks in the table', async () => {
    const live = accuracy.body.live;
    server.use(
      http.get(`${apiBaseUrl}/repos/${REPO}/accuracy`, () =>
        HttpResponse.json({
          ...accuracy.body,
          live: {
            ...live,
            dismissalRateByWeek: live.dismissalRateByWeek.map((w) => ({ ...w, rate: null })),
          },
        }),
      ),
    );
    renderOverview();
    const trends = await screen.findByRole(
      'region',
      { name: 'Trends over time' },
      { timeout: 3000 },
    );
    const dismissal = await within(trends).findByRole('region', { name: 'Dismissal rate' });
    expect(within(dismissal).getByText('No weeks with enough data yet.')).toBeInTheDocument();
    expect(within(trends).getAllByText('No weeks with enough data yet.')).toHaveLength(1);
    await userEvent.click(within(dismissal).getByRole('button', { name: 'View as table' }));
    expect(within(dismissal).getAllByRole('row')).toHaveLength(live.dismissalRateByWeek.length + 1);
  });

  it('a failing E14 shows an error in the trends section only', async () => {
    server.use(
      http.get(`${apiBaseUrl}/repos/${REPO}/accuracy`, () =>
        HttpResponse.json({}, { status: 500 }),
      ),
    );
    renderOverview();
    const trends = await screen.findByRole(
      'region',
      { name: 'Trends over time' },
      { timeout: 3000 },
    );
    expect(await within(trends).findByRole('alert', {}, { timeout: 3000 })).toHaveTextContent(
      'Retry',
    );
    expect(screen.getByText(/of call edges could not be resolved/)).toBeInTheDocument();
  });
});
