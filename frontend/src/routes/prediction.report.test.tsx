import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';

import high from '../../../shared/contracts/mocks/E10/high.json';
import over from '../../../shared/contracts/mocks/E10/over-budget.json';
import zero from '../../../shared/contracts/mocks/E10/zero-unresolved.json';

import { apiBaseUrl } from '@/lib/env';
import { createAppRouter } from '@/lib/router';
import { server } from '@/mocks/server';
import { testQueryClient } from '@/test/render';

const ID = high.body.id;

/** The repo frame mounts once E06 answers and re-mounts the report; interact only after that. */
const frameReady = () => screen.findAllByRole('link', { name: 'Pull requests' }, { timeout: 3000 });

function renderAt(path: string) {
  const router = createAppRouter(testQueryClient(), createMemoryHistory({ initialEntries: [path] }));
  render(<RouterProvider router={router} />);
  return router;
}
const serve = (body: object) => server.use(http.get(`${apiBaseUrl}/predictions/${ID}`, () => HttpResponse.json(body)));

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
});
