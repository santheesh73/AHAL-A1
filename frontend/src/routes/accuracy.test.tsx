import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { beforeAll, describe, expect, it } from 'vitest';

import accuracy from '../../../shared/contracts/mocks/E14/default.json';
import noBacktest from '../../../shared/contracts/mocks/E14/no-backtest.json';
import notEligible from '../../../shared/contracts/mocks/E14/not-eligible.json';

import { accuracyQueryOptions } from '@/features/accuracy/hooks/useAccuracy';
import { apiBaseUrl } from '@/lib/env';
import { POLL } from '@/lib/query';
import { createAppRouter } from '@/lib/router';
import { server } from '@/mocks/server';
import { testQueryClient } from '@/test/render';
import { LOAD_ROUTES_MS, loadRoutes } from '@/test/routes';

const REPO = accuracy.body.repoId;
const url = `${apiBaseUrl}/repos/${REPO}/accuracy`;
const backtest = accuracy.body.backtest;

function renderAccuracy() {
  const queryClient = testQueryClient();
  const router = createAppRouter(queryClient, createMemoryHistory({ initialEntries: [`/repos/${REPO}/accuracy`] }));
  render(<RouterProvider router={router} />);
  return { queryClient };
}

const section = (name: string) => screen.findByRole('region', { name }, { timeout: 3000 });
async function asTable(name: string) {
  const s = await section(name);
  await userEvent.click(within(s).getByRole('button', { name: 'View as table' }));
  return within(s).getByRole('table');
}
const rows = (table: HTMLElement) =>
  within(table)
    .getAllByRole('row')
    .slice(1)
    .map((r) => [...r.querySelectorAll('th, td')].map((c) => c.textContent));

beforeAll(() => loadRoutes('/_authed/repos/$repoId/accuracy'), LOAD_ROUTES_MS);

describe('S8 accuracy', () => {
  it('shows the backtest card with the fingerprint, report link and test selection', async () => {
    renderAccuracy();
    expect(await screen.findByText('200', {}, { timeout: 3000 })).toBeInTheDocument();
    expect(screen.getByText('Status').nextSibling).toHaveTextContent('Completed');
    expect(screen.getByText('T1, T2, T3')).toBeInTheDocument();
    expect(screen.getByText(backtest.preregistrationHash)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copy fingerprint' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Full backtest report/ })).toHaveAttribute('href', backtest.reportUrl);
    expect(screen.getByText('Test-selection recall').nextSibling).toHaveTextContent('96%');
    expect(screen.getByText('CI time saved').nextSibling).toHaveTextContent('34%');
    expect(screen.getByText('Enforced test selection: Eligible')).toBeInTheDocument();
  });

  it('Recall vs baselines: table has all four metrics per method in API order with the PRD names', async () => {
    renderAccuracy();
    const table = await asTable('Recall vs baselines');
    expect(within(table).getAllByRole('columnheader').map((h) => h.textContent)).toEqual([
      'Method',
      'Recall@10',
      'Recall@25',
      'Precision@10',
      'Precision@25',
    ]);
    expect(rows(table)).toEqual([
      ['AHAL', '49%', '64%', '31%', '19%'],
      ['Co-change only', '38%', '51%', '24%', '15%'],
      ['Static only', '35%', '47%', '22%', '14%'],
      ['Directory proximity', '27%', '36%', '17%', '11%'],
      ['Changed files only', '21%', '21%', '21%', '21%'],
    ]);
  });

  it('Recall vs budget: one row per method, one column per k', async () => {
    renderAccuracy();
    const table = await asTable('Recall vs budget');
    expect(within(table).getAllByRole('columnheader').map((h) => h.textContent)).toEqual([
      'Method',
      'Top 5',
      'Top 10',
      'Top 25',
      'Top 50',
      'Top 100',
    ]);
    expect(rows(table)[0]).toEqual(['AHAL', '33%', '49%', '64%', '74%', '81%']);
    expect(rows(table)).toHaveLength(5);
  });

  it('Live trends: null dismissal weeks read "—" in the table; UNRESOLVED rate has its own table', async () => {
    renderAccuracy();
    const dismissal = await asTable('Dismissal rate');
    expect(rows(dismissal)[0]).toEqual(['Nov 2', '—', '12']);
    expect(rows(dismissal)[1]).toEqual(['Nov 9', '24%', '96']);
    const unresolved = await asTable('UNRESOLVED rate');
    expect(rows(unresolved)[0]).toEqual(['Nov 2', '11%']);
  });

  it('not eligible: gate shows the reason', async () => {
    server.use(http.get(url, () => HttpResponse.json(notEligible.body)));
    renderAccuracy();
    expect(await screen.findByText('Enforced test selection: Not yet eligible', {}, { timeout: 3000 })).toBeInTheDocument();
    expect(screen.getByText(notEligible.body.gates.reason)).toBeInTheDocument();
  });

  it('running: says so and polls until the backtest finishes', async () => {
    let calls = 0;
    server.use(
      http.get(url, () => {
        calls += 1;
        return HttpResponse.json({ ...accuracy.body, backtest: { ...backtest, status: 'running', completedAt: null } });
      }),
    );
    const { queryClient } = renderAccuracy();
    expect(
      await screen.findByText('Backtest running. This page updates when it finishes.', {}, { timeout: 3000 }),
    ).toBeInTheDocument();
    const query = queryClient.getQueryCache().findAll({ queryKey: ['accuracy'], exact: false })[0];
    // The hook's own option, applied to the cached (running) query.
    const interval = accuracyQueryOptions(REPO).refetchInterval;
    expect(typeof interval === 'function' ? interval(query as never) : interval).toBe(POLL.accuracy);
    expect(calls).toBeGreaterThan(0);
  });

  it('failed: an alert above the partial results', async () => {
    server.use(http.get(url, () => HttpResponse.json({ ...accuracy.body, backtest: { ...backtest, status: 'failed' } })));
    renderAccuracy();
    expect(await screen.findByText('Backtest failed', {}, { timeout: 3000 })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Backtest failed'));
  });

  it('no backtest: empty state, but the gate and live trends (UNRESOLVED rate) stay', async () => {
    server.use(http.get(url, () => HttpResponse.json(noBacktest.body)));
    renderAccuracy();
    expect(await screen.findByText('No backtest yet', {}, { timeout: 3000 })).toBeInTheDocument();
    expect(screen.getByText('Enforced test selection: Not yet eligible')).toBeInTheDocument();
    expect(await section('UNRESOLVED rate')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Recall vs baselines' })).not.toBeInTheDocument();
  });

  it('empty trends say so', async () => {
    server.use(
      http.get(url, () =>
        HttpResponse.json({ ...accuracy.body, live: { dismissalRateByWeek: [], unresolvedRateByWeek: [] } }),
      ),
    );
    renderAccuracy();
    expect(await screen.findAllByText('No weeks of data yet.', {}, { timeout: 3000 })).toHaveLength(2);
  });
});
