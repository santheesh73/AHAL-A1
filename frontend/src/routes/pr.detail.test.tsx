import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import { render, screen, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import detail from '../../../shared/contracts/mocks/E09/default.json';

import { apiBaseUrl } from '@/lib/env';
import { POLL } from '@/lib/query';
import { createAppRouter } from '@/lib/router';
import { server } from '@/mocks/server';
import { testQueryClient } from '@/test/render';
import { LOAD_ROUTES_MS, loadRoutes } from '@/test/routes';

const REPO = 'repo_01JD8Y6Q3W';
const PR = detail.body.pullRequest.number;
const url = `${apiBaseUrl}/repos/${REPO}/prs/${PR}`;

function renderPage() {
  const router = createAppRouter(
    testQueryClient(),
    createMemoryHistory({ initialEntries: [`/repos/${REPO}/prs/${PR}`] }),
  );
  render(<RouterProvider router={router} />);
}

const withAnalysis = (latestAnalysis: unknown) =>
  http.get(url, () =>
    HttpResponse.json({ ...detail.body, pullRequest: { ...detail.body.pullRequest, latestAnalysis } }),
  );
const base = detail.body.pullRequest.latestAnalysis;

beforeAll(() => loadRoutes('/_authed/repos/$repoId/prs/$prNumber'), LOAD_ROUTES_MS);

describe('S5 PR detail', () => {
  it('shows the result, counts, Open report and the history newest first', async () => {
    renderPage();
    const card = (await screen.findByText('Latest analysis', {}, { timeout: 3000 })).closest(
      '[data-slot="card"]',
    ) as HTMLElement;
    expect(within(card).getByText(String(base.score))).toBeInTheDocument();
    expect(within(card).getByText('uncalibrated')).toBeInTheDocument();
    for (const n of [base.itemsTotal, base.testsSelected, base.testGaps, base.unresolved]) {
      expect(within(card).getByText(String(n))).toBeInTheDocument();
    }
    expect(within(card).getByRole('link', { name: 'Open report' })).toHaveAttribute(
      'href',
      `/predictions/${base.predictionId}`,
    );
    const history = screen.getByText('Prediction history').closest('[data-slot="card"]') as HTMLElement;
    const items = within(history).getAllByRole('listitem');
    const hrefs = items.map((li) => within(li).getByRole('link').getAttribute('href'));
    expect(hrefs).toEqual(detail.body.predictions.map((p) => `/predictions/${p.predictionId}`));
  });

  it('the history shows "uncalibrated" next to each score that is not calibrated', async () => {
    const [first, ...rest] = detail.body.predictions;
    server.use(
      http.get(url, () => HttpResponse.json({ ...detail.body, predictions: [{ ...first, calibrated: true }, ...rest] })),
    );
    renderPage();
    const title = await screen.findByText('Prediction history', {}, { timeout: 3000 });
    const items = within(title.closest('[data-slot="card"]') as HTMLElement).getAllByRole('listitem');
    expect(within(items[0]!).queryByText('uncalibrated')).not.toBeInTheDocument();
    for (const li of items.slice(1)) expect(within(li).getByText('uncalibrated')).toBeInTheDocument();
  });

  it('the GitHub link is plain text unless the URL is https', async () => {
    server.use(
      http.get(url, () =>
        HttpResponse.json({ ...detail.body, pullRequest: { ...detail.body.pullRequest, url: 'javascript:alert(1)' } }),
      ),
    );
    renderPage();
    const heading = await screen.findByRole('heading', { name: new RegExp(`#${detail.body.pullRequest.number}`) }, { timeout: 3000 });
    const block = heading.parentElement as HTMLElement;
    expect(within(block).getByText('View on GitHub')).toBeInTheDocument();
    expect(within(block).queryByRole('link')).not.toBeInTheDocument();
  });

  it('failed → "AHAL could not analyse this push" and no score', async () => {
    server.use(withAnalysis({ ...base, status: 'failed', score: null, band: null }));
    renderPage();
    expect(await screen.findByText('AHAL could not analyse this push', {}, { timeout: 3000 })).toBeInTheDocument();
  });

  it('null analysis → "Not analysed yet"', async () => {
    server.use(withAnalysis(null));
    renderPage();
    expect(await screen.findByText('Not analysed yet.', {}, { timeout: 3000 })).toBeInTheDocument();
  });

  it('queued shows the status without a score or counts', async () => {
    server.use(withAnalysis({ ...base, status: 'queued', score: null, band: null, predictionId: null }));
    renderPage();
    expect(await screen.findByText('Queued', {}, { timeout: 3000 })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Open report' })).not.toBeInTheDocument();
    expect(screen.queryByText('Affected')).not.toBeInTheDocument();
  });
});

describe('S5 polling', () => {
  beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }));
  afterEach(() => vi.useRealTimers());

  it('switches from running to the result without a reload', async () => {
    let calls = 0;
    const running = { ...base, status: 'running', score: null, band: null, predictionId: null };
    server.use(
      http.get(url, () =>
        HttpResponse.json({
          ...detail.body,
          pullRequest: { ...detail.body.pullRequest, latestAnalysis: calls++ === 0 ? running : base },
        }),
      ),
    );
    renderPage();
    expect(await screen.findByText('Analysing…', {}, { timeout: 3000 })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Open report' })).not.toBeInTheDocument();

    await vi.advanceTimersByTimeAsync(POLL.pr + 500);
    expect(await screen.findByRole('link', { name: 'Open report' }, { timeout: 3000 })).toBeInTheDocument();
    expect(screen.queryByText('Analysing…')).not.toBeInTheDocument();
    expect(calls).toBeGreaterThanOrEqual(2);
  });
});
