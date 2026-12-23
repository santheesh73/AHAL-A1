import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import repoDefault from '../../../shared/contracts/mocks/E06/default.json';
import noBacktest from '../../../shared/contracts/mocks/E14/no-backtest.json';
import settingsDefault from '../../../shared/contracts/mocks/E15/default.json';

import { onboardingKey } from '@/features/overview/components/GetStarted';
import { apiBaseUrl } from '@/lib/env';
import { createAppRouter } from '@/lib/router';
import { server } from '@/mocks/server';
import { testQueryClient } from '@/test/render';
import { LOAD_ROUTES_MS, loadRoutes } from '@/test/routes';

const REPO = 'repo_01JD8Y6Q3W';

function renderOverview() {
  const router = createAppRouter(
    testQueryClient(),
    createMemoryHistory({ initialEntries: [`/repos/${REPO}`] }),
  );
  render(<RouterProvider router={router} />);
}

const noBacktestYet = () =>
  server.use(
    http.get(`${apiBaseUrl}/repos/${REPO}/accuracy`, () => HttpResponse.json(noBacktest.body)),
  );

const card = () => screen.findByRole('region', { name: 'Get started' }, { timeout: 3000 });

afterEach(() => vi.restoreAllMocks());

beforeAll(() => loadRoutes('/_authed/repos/$repoId/'), LOAD_ROUTES_MS);

describe('S3 Get started (F6)', () => {
  it('is hidden when every step is done (default mocks)', async () => {
    renderOverview();
    await screen.findByRole('region', { name: 'Trends over time' }, { timeout: 3000 });
    await screen.findByText(/of call edges could not be resolved/, {}, { timeout: 3000 });
    expect(screen.queryByRole('region', { name: 'Get started' })).not.toBeInTheDocument();
  });

  it('lists the steps in order with text status and links for the ones left to do', async () => {
    noBacktestYet();
    renderOverview();
    const region = await card();
    expect(within(region).getByText('4 of 6 done')).toBeInTheDocument();
    const items = within(region).getAllByRole('listitem');
    expect(items.map((li) => li.textContent)).toEqual([
      'Install the GitHub AppDone',
      'Index the historyDone',
      'Run the backtestTo doView accuracy',
      'Analyse a first pull requestDone',
      'Review the settingsDone',
      'Become eligible for enforced test selectionTo doView the gate',
    ]);
    expect(within(region).getByRole('link', { name: 'View accuracy' })).toHaveAttribute(
      'href',
      `/repos/${REPO}/accuracy`,
    );
  });

  it('dismissal is remembered per repo and moves focus to the page heading', async () => {
    noBacktestYet();
    renderOverview();
    const region = await card();
    await userEvent.click(within(region).getByRole('button', { name: 'Dismiss get started' }));
    expect(screen.queryByRole('region', { name: 'Get started' })).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Overview', level: 2 })).toHaveFocus();
    expect(window.localStorage.getItem(onboardingKey(REPO))).toBe('1');
  });

  it('stays hidden after a dismissal stored earlier', async () => {
    window.localStorage.setItem(onboardingKey(REPO), '1');
    noBacktestYet();
    renderOverview();
    await screen.findByRole('region', { name: 'Trends over time' }, { timeout: 3000 });
    await screen.findByText(/of call edges could not be resolved/, {}, { timeout: 3000 });
    expect(screen.queryByRole('region', { name: 'Get started' })).not.toBeInTheDocument();
  });

  it('still works when storage is unavailable', async () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    noBacktestYet();
    renderOverview();
    const region = await card();
    await userEvent.click(within(region).getByRole('button', { name: 'Dismiss get started' }));
    expect(screen.queryByRole('region', { name: 'Get started' })).not.toBeInTheDocument();
  });

  it('a failing source reads "Couldn\'t check", never a guess', async () => {
    server.use(
      http.get(`${apiBaseUrl}/repos/${REPO}/accuracy`, () =>
        HttpResponse.json({}, { status: 500 }),
      ),
    );
    renderOverview();
    const region = await card();
    const items = within(region).getAllByRole('listitem');
    expect(items[2]).toHaveTextContent("Run the backtestCouldn't check");
    expect(items[5]).toHaveTextContent("Become eligible for enforced test selectionCouldn't check");
    expect(within(region).queryByText('To do')).not.toBeInTheDocument();
    expect(within(region).getByText('4 of 6 done')).toBeInTheDocument();
  });

  it('non-admins are told to ask an admin instead of a link to a read-only page', async () => {
    noBacktestYet();
    server.use(
      http.get(`${apiBaseUrl}/repos/${REPO}`, () =>
        HttpResponse.json({
          ...repoDefault.body,
          permissions: { ...repoDefault.body.permissions, canAdmin: false },
        }),
      ),
      http.get(`${apiBaseUrl}/repos/${REPO}/settings`, () =>
        HttpResponse.json(
          { ...settingsDefault.body, updatedBy: null },
          { headers: settingsDefault.headers },
        ),
      ),
    );
    renderOverview();
    const region = await card();
    expect(within(region).getAllByRole('listitem')[4]).toHaveTextContent(
      'Review the settingsTo doAsk a repo admin',
    );
    expect(within(region).queryByRole('link', { name: 'Open settings' })).not.toBeInTheDocument();
  });

  it('once dismissed, the card makes no requests of its own', async () => {
    window.localStorage.setItem(onboardingKey(REPO), '1');
    const seen: string[] = [];
    const record = ({ request }: { request: Request }) => {
      seen.push(new URL(request.url).pathname + new URL(request.url).search);
    };
    server.events.on('request:start', record);
    try {
      renderOverview();
      await screen.findByRole('region', { name: 'Trends over time' }, { timeout: 3000 });
      await new Promise((r) => setTimeout(r, 300));
    } finally {
      server.events.removeListener('request:start', record);
    }
    expect(seen.filter((u) => u.includes('/prs') || u.endsWith('/settings'))).toEqual([]);
  });
});
