import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { beforeAll, describe, expect, it } from 'vitest';

import repoBody from '../../../shared/contracts/mocks/E06/default.json';
import high from '../../../shared/contracts/mocks/E10/high.json';
import over from '../../../shared/contracts/mocks/E10/over-budget.json';
import zero from '../../../shared/contracts/mocks/E10/zero-unresolved.json';

import { apiBaseUrl } from '@/lib/env';
import { queryKeys } from '@/lib/query';
import { createAppRouter } from '@/lib/router';
import { server } from '@/mocks/server';
import { testQueryClient } from '@/test/render';
import { LOAD_ROUTES_MS, loadRoutes } from '@/test/routes';

const ID = high.body.id;

/** The repo frame mounts once E06 answers and re-mounts the report; interact only after that. */
const frameReady = () => screen.findAllByRole('link', { name: 'Pull requests' }, { timeout: 3000 });

function renderWithClient(path: string) {
  const queryClient = testQueryClient();
  const router = createAppRouter(queryClient, createMemoryHistory({ initialEntries: [path] }));
  render(<RouterProvider router={router} />);
  return { router, queryClient };
}
const renderAt = (path: string) => renderWithClient(path).router;
const serve = (body: object) => server.use(http.get(`${apiBaseUrl}/predictions/${ID}`, () => HttpResponse.json(body)));

beforeAll(() => loadRoutes('/_authed/predictions/$predictionId'), LOAD_ROUTES_MS);

describe('S6 report page', () => {
  it('tab labels carry counts, and Unresolved shows 0', async () => {
    serve(zero.body);
    renderAt(`/predictions/${ID}`);
    const tabs = await screen.findAllByRole('tab', {}, { timeout: 3000 });
    expect(tabs.map((t) => t.textContent)).toEqual([
      `Affected (${zero.body.itemsTotal})`,
      `Tests (${zero.body.tests.selectedCount})`,
      `Test gaps (${zero.body.testGaps.length})`,
      'Unresolved (0)',
      'Graph',
    ]);
  });

  it('without a comment link the header says only that, whatever the risk', async () => {
    serve({ ...high.body, commentUrl: null });
    renderAt(`/predictions/${ID}`);
    expect(await screen.findByText('No PR comment', {}, { timeout: 3000 })).toBeInTheDocument();
    expect(screen.queryByText(/low risk/i)).not.toBeInTheDocument();
  });

  it('Check run and PR comment are plain text unless the URL is https', async () => {
    serve({ ...high.body, checkRunUrl: 'javascript:alert(1)', commentUrl: 'http://github.com/o/r' });
    renderAt(`/predictions/${ID}`);
    await frameReady();
    expect(await screen.findByText('Check run')).toBeInTheDocument();
    expect(screen.getByText('PR comment')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Check run|PR comment/ })).not.toBeInTheDocument();
  });

  it('when access is lost, the repository frame goes with the report', async () => {
    const { queryClient } = renderWithClient(`/predictions/${ID}`);
    await frameReady();
    server.use(
      http.get(`${apiBaseUrl}/predictions/${ID}`, () =>
        HttpResponse.json(
          { type: 'about:blank', title: 'n', status: 404, code: 'not_found', detail: 'n', instance: '/', requestId: 'r' },
          { status: 404 },
        ),
      ),
    );
    await act(() => queryClient.refetchQueries({ queryKey: queryKeys.prediction(ID) }));
    expect(await screen.findByText('Page not found')).toBeInTheDocument();
    expect(screen.queryByText(repoBody.body.fullName)).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Pull requests' })).not.toBeInTheDocument();
  });

  it('?tab= selects the tab on load and clicking a tab writes it', async () => {
    const router = renderAt(`/predictions/${ID}?tab=tests`);
    await frameReady();
    expect(await screen.findByRole('tab', { name: /^Tests/ }, { timeout: 3000 })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('button', { name: /Copy command/ })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('tab', { name: /^Unresolved/ }));
    
    await waitFor(() => expect(router.state.location.search).toMatchObject({ tab: 'unresolved' }));
    expect(screen.getByText(/couldn't trace from the code alone/)).toBeInTheDocument();
  });

  it('the Affected footer links to the graph tab when items are truncated', async () => {
    serve(over.body);
    const router = renderAt(`/predictions/${ID}`);
    await frameReady();
    const link = await screen.findByRole('link', { name: 'Open the graph' }, { timeout: 3000 });
    expect(link.parentElement?.textContent).toBe(
      `Showing top ${over.body.items.length} of ${over.body.itemsTotal}. Open the graph to see all.`,
    );
    await userEvent.click(link);
    await waitFor(() => expect(router.state.location.search).toMatchObject({ tab: 'graph' }));
  });

  it('shows the risk panel with "uncalibrated" next to the score and the header links', async () => {
    renderAt(`/predictions/${ID}`);
    const risk = (await screen.findByText('Risk', {}, { timeout: 3000 })).closest('[data-slot="card"]') as HTMLElement;
    expect(within(risk).getAllByText('uncalibrated').length).toBeGreaterThan(0);
    expect(screen.getByRole('link', { name: /^PR #\d+$/ })).toHaveAttribute(
      'href',
      `/repos/${high.body.repoId}/prs/${high.body.prNumber}`,
    );
  });

  it('Undo calls E13, clears "Marked wrong" and keeps the focused column in place', async () => {
    const items = high.body.items.map((it, i) =>
      i === 0 ? { ...it, dismissed: { dismissalId: 'dis_01JDA1PB01', reason: 'test_only' } } : it,
    );
    serve({ ...high.body, items });
    const deletes: string[] = [];
    server.events.on('request:start', ({ request }) => {
      if (request.method === 'DELETE') deletes.push(new URL(request.url).pathname);
    });
    renderAt(`/predictions/${ID}`);
    await frameReady();
    await userEvent.click(await screen.findByRole('button', { name: /^Undo/ }, { timeout: 3000 }));
    await waitFor(() => expect(screen.queryByText(/Marked wrong/)).not.toBeInTheDocument());
    expect(deletes.some((p) => p.endsWith('/dismissals/dis_01JDA1PB01'))).toBe(true);
    expect(screen.getByRole('columnheader', { name: 'Actions' })).toBeInTheDocument();
  });

  it('a row expanded before the repo frame appears stays expanded', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => (release = r));
    server.use(
      http.get(`${apiBaseUrl}/repos/${high.body.repoId}`, async () => {
        await gate;
        return HttpResponse.json(repoBody.body);
      }),
    );
    renderAt(`/predictions/${ID}`);
    const toggle = (await screen.findAllByRole('button', { name: /Show evidence for/ }, { timeout: 3000 }))[0]!;
    await userEvent.click(toggle);
    expect(screen.getByRole('list', { name: 'Evidence path' })).toBeInTheDocument();
    release();
    await frameReady();
    expect(screen.getByRole('list', { name: 'Evidence path' })).toBeInTheDocument();
  });
});
