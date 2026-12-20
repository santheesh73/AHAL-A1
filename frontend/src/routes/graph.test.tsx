import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { describe, expect, it, vi } from 'vitest';

import small from '../../../shared/contracts/mocks/E11/small.json';
import truncated from '../../../shared/contracts/mocks/E11/truncated.json';

import { apiBaseUrl } from '@/lib/env';
import { createAppRouter } from '@/lib/router';
import { server } from '@/mocks/server';
import { testQueryClient } from '@/test/render';

// Cytoscape needs a real canvas (covered in e2e). The stand-in exposes the props it receives.
vi.mock('@/features/graph/components/GraphCanvas', async () => {
  const { forwardRef } = await import('react');
  return {
    GraphCanvas: forwardRef(function GraphCanvas(
      props: { graph: { nodes: { id: string }[] }; selected?: string; onSelect: (id: string) => void },
      _ref,
    ) {
      return (
        <div data-testid="graph-canvas" data-selected={props.selected ?? ''}>
          {props.graph.nodes.length} nodes
          <button
            type="button"
            onClick={() => props.onSelect(props.graph.nodes.find((n) => n.id.startsWith('item_'))!.id)}
          >
            tap an item node
          </button>
        </div>
      );
    }),
  };
});

const PRED = 'pred_01JDA1P9Q8';
const graphUrl = `${apiBaseUrl}/predictions/${PRED}/graph`;

function renderAt(search: string) {
  const router = createAppRouter(
    testQueryClient(),
    createMemoryHistory({ initialEntries: [`/predictions/${PRED}?tab=graph${search}`] }),
  );
  render(<RouterProvider router={router} />);
  return router;
}

function recordGraphRequests() {
  const seen: URLSearchParams[] = [];
  server.events.on('request:start', ({ request }) => {
    const u = new URL(request.url);
    if (u.pathname.endsWith(`/predictions/${PRED}/graph`)) seen.push(u.searchParams);
  });
  return seen;
}

describe('S7 graph tab', () => {
  it('renders the canvas with every node and no truncation banner for E11 small', async () => {
    renderAt('');
    expect(await screen.findByTestId('graph-canvas', {}, { timeout: 3000 })).toHaveTextContent(
      `${small.body.nodes.length} nodes`,
    );
    expect(screen.queryByText(/^Showing \d+ of \d+ nodes/)).not.toBeInTheDocument();
  });

  it('shows the truncation banner', async () => {
    server.use(http.get(graphUrl, () => HttpResponse.json(truncated.body)));
    renderAt('');
    expect(
      await screen.findByText(
        `Showing ${truncated.body.nodes.length} of ${truncated.body.totalNodes} nodes. Lower the depth or filter sources to focus.`,
        {},
        { timeout: 3000 },
      ),
    ).toBeInTheDocument();
  });

  it('depth and sources write the URL and refetch E11 with them', async () => {
    const seen = recordGraphRequests();
    const router = renderAt('');
    await screen.findByTestId('graph-canvas', {}, { timeout: 3000 });
    const user = userEvent.setup();
    fireEvent.change(screen.getByRole('slider', { name: 'Depth' }), { target: { value: '4' } });
    await waitFor(() => expect(router.state.location.search).toMatchObject({ depth: 4 }));
    await user.click(screen.getByRole('checkbox', { name: 'HISTORY' }));
    await waitFor(() => expect(router.state.location.search).toMatchObject({ source: 'STATIC,BOTH' }));
    await waitFor(() =>
      expect(seen.some((p) => p.get('depth') === '4' && p.get('source') === 'STATIC,BOTH')).toBe(true),
    );
    // Re-checking the last source clears the filter.
    await user.click(screen.getByRole('checkbox', { name: 'HISTORY' }));
    await waitFor(() => expect(router.state.location.search).not.toHaveProperty('source'));
  });

  it('selecting a node opens its details with evidence, and the selection is in the URL', async () => {
    const router = renderAt('');
    await userEvent.click(await screen.findByRole('button', { name: 'tap an item node' }, { timeout: 3000 }));
    const node = small.body.nodes.find((n) => n.id.startsWith('item_'))!;
    await waitFor(() => expect(router.state.location.search).toMatchObject({ node: node.id }));
    const details = await screen.findByRole('region', { name: node.label });
    expect(within(details).getByRole('list', { name: 'Evidence path' })).toBeInTheDocument();
    expect(within(details).getByRole('heading', { name: node.label })).toHaveFocus();
    await userEvent.click(within(details).getByRole('button', { name: 'Close node details' }));
    await waitFor(() => expect(router.state.location.search).not.toHaveProperty('node'));
  });

  it('keeps the selection after a refetch when the node still exists, clears it otherwise', async () => {
    const keep = small.body.nodes[1]!.id;
    const router = renderAt(`&node=${keep}`);
    await screen.findByRole('region', { name: small.body.nodes[1]!.label }, { timeout: 3000 });
    await userEvent.click(screen.getByRole('checkbox', { name: 'HISTORY' }));
    await waitFor(() => expect(router.state.location.search).toMatchObject({ source: 'STATIC,BOTH' }));
    await new Promise((r) => setTimeout(r, 200));
    expect(router.state.location.search).toMatchObject({ node: keep });

    // A refetch that no longer contains the node clears it.
    server.use(
      http.get(graphUrl, () =>
        HttpResponse.json({
          ...small.body,
          nodes: small.body.nodes.filter((n) => n.id !== keep),
          edges: small.body.edges.filter((e) => e.source !== keep && e.target !== keep),
        }),
      ),
    );
    await userEvent.click(screen.getByRole('checkbox', { name: 'BOTH' }));
    await waitFor(() => expect(router.state.location.search).not.toHaveProperty('node'), { timeout: 3000 });
  });

  it('List view shows the same nodes, sorts and selects by keyboard', async () => {
    const router = renderAt('&view=list');
    const table = await screen.findByRole('table', { name: 'Graph nodes' }, { timeout: 3000 });
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(small.body.nodes.length);
    expect(rows.map((r) => within(r).getAllByRole('button')[0]!.textContent.replace('(changed)', ''))).toEqual(
      small.body.nodes.map((n) => n.label),
    );
    const user = userEvent.setup();
    const depthHeader = within(table).getByRole('columnheader', { name: 'Depth' });
    within(depthHeader).getByRole('button').focus();
    await user.keyboard('{Enter}{Enter}');
    expect(depthHeader).toHaveAttribute('aria-sort', 'descending');
    const firstDepth = within(within(table).getAllByRole('row')[1]!).getAllByRole('cell')[2]!.textContent;
    expect(Number(firstDepth)).toBe(Math.max(...small.body.nodes.map((n) => n.depth)));
    const firstButton = within(within(table).getAllByRole('row')[1]!).getAllByRole('button')[0]!;
    firstButton.focus();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(router.state.location.search).toHaveProperty('node'));
    expect(firstButton).toHaveAttribute('aria-pressed', 'true');
  });

  it('search narrows the list and announces the match count', async () => {
    const router = renderAt('&view=list');
    await screen.findByRole('table', { name: 'Graph nodes' }, { timeout: 3000 });
    await userEvent.type(screen.getByRole('searchbox', { name: 'Search nodes' }), 'checkout');
    await waitFor(() => expect(router.state.location.search).toMatchObject({ q: 'checkout' }), { timeout: 2000 });
    const expected = small.body.nodes.filter(
      (n) => n.label.toLowerCase().includes('checkout') || n.ref.symbol.toLowerCase().includes('checkout'),
    ).length;
    expect(screen.getByText(`${expected} ${expected === 1 ? 'match' : 'matches'}`)).toBeInTheDocument();
    expect(within(screen.getByRole('table', { name: 'Graph nodes' })).getAllByRole('row')).toHaveLength(expected + 1);
  });
});
