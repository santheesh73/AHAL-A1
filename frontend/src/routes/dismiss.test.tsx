import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { beforeAll, describe, expect, it } from 'vitest';

import high from '../../../shared/contracts/mocks/E10/high.json';
import conflict from '../../../shared/contracts/mocks/E12/conflict.json';

import { apiBaseUrl } from '@/lib/env';
import { createAppRouter } from '@/lib/router';
import { server } from '@/mocks/server';
import { testQueryClient } from '@/test/render';
import { LOAD_ROUTES_MS, loadRoutes } from '@/test/routes';

const ID = high.body.id;
const first = high.body.items[0]!;
const firstLabel = first.ref.symbol.split('#').pop()!;
const dismissalsUrl = `${apiBaseUrl}/predictions/${ID}/items/${first.id}/dismissals`;

const problem = (status: number, code: string, extra: Record<string, unknown> = {}) =>
  HttpResponse.json(
    { type: 'about:blank', title: code, status, code, detail: code, instance: '/', requestId: 'r', ...extra },
    { status },
  );

function renderReport() {
  const router = createAppRouter(testQueryClient(), createMemoryHistory({ initialEntries: [`/predictions/${ID}`] }));
  render(<RouterProvider router={router} />);
  return router;
}

/** Collects E12 bodies and E13 paths. */
function requestLog() {
  const posts: unknown[] = [];
  const deletes: string[] = [];
  server.events.on('request:start', ({ request }) => {
    if (request.method === 'POST' && request.url.includes('/dismissals')) {
      void request.clone().json().then((b) => posts.push(b));
    }
    if (request.method === 'DELETE') deletes.push(new URL(request.url).pathname);
  });
  return { posts, deletes };
}

/** The repo frame mounts after E06 and re-renders the report; interact only after it. */
const frameReady = () => screen.findAllByRole('link', { name: 'Pull requests' }, { timeout: 3000 });
const markButton = () =>
  screen.findByRole('button', { name: `Mark as wrong: ${firstLabel}` }, { timeout: 3000 });

async function openDialog() {
  await frameReady();
  await userEvent.click(await markButton());
  return screen.findByRole('dialog', { name: 'Mark as wrong' });
}

beforeAll(() => loadRoutes('/_authed/predictions/$predictionId'), LOAD_ROUTES_MS);

describe('Mark as wrong (DismissDialog → E12) and Undo (E13)', () => {
  it('lists the reasons in contract order and needs one', async () => {
    renderReport();
    const dialog = await openDialog();
    expect(within(dialog).getAllByRole('radio').map((r) => r.parentElement?.textContent)).toEqual([
      'Dynamic dispatch',
      'Test-only change',
      'Generated code',
      'Not relevant',
      'Other',
    ]);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Mark as wrong' }));
    expect(await within(dialog).findByText('Choose a reason.')).toBeInTheDocument();
    const radios = within(dialog).getAllByRole('radio');
    expect(radios[0]).toHaveFocus();
    expect(within(dialog).getByRole('radiogroup')).toHaveAccessibleDescription('Choose a reason.');
  });

  it('sends the reason, marks the row optimistically and moves focus to Undo', async () => {
    const log = requestLog();
    renderReport();
    const dialog = await openDialog();
    await userEvent.click(within(dialog).getByRole('radio', { name: 'Dynamic dispatch' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Mark as wrong' }));
    expect(await screen.findByText('Marked wrong · Dynamic dispatch')).toBeInTheDocument();
    await waitFor(() => expect(log.posts).toEqual([{ reason: 'dynamic_dispatch' }]));
    const undo = await screen.findByRole('button', { name: `Undo marking ${firstLabel} as wrong` });
    await waitFor(() => expect(undo).toHaveFocus());
    // The success toast offers Undo too.
    expect(await screen.findByText('Marked as wrong')).toBeInTheDocument();
  });

  it('Other needs a note of 1–500 characters, with a counter', async () => {
    const log = requestLog();
    renderReport();
    const dialog = await openDialog();
    await userEvent.click(within(dialog).getByRole('radio', { name: 'Other' }));
    expect(within(dialog).getByLabelText(/Note/)).toHaveAccessibleName('Note (required)');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Mark as wrong' }));
    expect(await within(dialog).findByText('Add a note to explain "Other".')).toBeInTheDocument();
    const note = within(dialog).getByLabelText(/Note/);
    await userEvent.click(note);
    await userEvent.paste('x'.repeat(501));
    expect(within(dialog).getByText('501 / 500')).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Mark as wrong' }));
    expect(await within(dialog).findByText('Keep the note to 500 characters.')).toBeInTheDocument();
    await userEvent.clear(note);
    await userEvent.type(note, '  Registered at runtime  ');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Mark as wrong' }));
    await waitFor(() => expect(log.posts).toEqual([{ reason: 'other', note: 'Registered at runtime' }]));
  });

  it('rolls back and keeps focus on Mark as wrong when E12 fails', async () => {
    server.use(http.post(dismissalsUrl, () => problem(500, 'internal')));
    renderReport();
    const dialog = await openDialog();
    await userEvent.click(within(dialog).getByRole('radio', { name: 'Not relevant' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Mark as wrong' }));
    const button = await markButton();
    await waitFor(() => expect(screen.queryByText(/Marked wrong ·/)).not.toBeInTheDocument());
    await waitFor(() => expect(button).toHaveFocus());
  });

  it('on 409 shows the existing dismissal with its own reason, and Undo deletes that one', async () => {
    // Marked in another tab since this report was loaded, with another reason.
    const dismissed = { dismissalId: conflict.body.existingDismissalId, reason: 'test_only' };
    let stored: typeof dismissed | null = null;
    server.use(
      http.get(`${apiBaseUrl}/predictions/${ID}`, () =>
        HttpResponse.json({
          ...high.body,
          items: high.body.items.map((it, i) => (i === 0 ? { ...it, dismissed: stored } : it)),
        }),
      ),
      http.post(dismissalsUrl, () => {
        stored = dismissed;
        return HttpResponse.json(conflict.body, { status: 409 });
      }),
    );
    const log = requestLog();
    renderReport();
    const dialog = await openDialog();
    await userEvent.click(within(dialog).getByRole('radio', { name: 'Generated code' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Mark as wrong' }));
    expect(await screen.findByText('You already marked this')).toBeInTheDocument();
    expect(await screen.findByText('Marked wrong · Test-only change')).toBeInTheDocument();
    await userEvent.click(await screen.findByRole('button', { name: `Undo marking ${firstLabel} as wrong` }));
    await waitFor(() => expect(log.deletes).toContain(`/api/v1/dismissals/${conflict.body.existingDismissalId}`));
  });

  it('Undo after the window (410) restores the mark and says so', async () => {
    const items = high.body.items.map((it, i) =>
      i === 0 ? { ...it, dismissed: { dismissalId: 'dis_01JDA1PB01', reason: 'test_only' } } : it,
    );
    server.use(
      http.get(`${apiBaseUrl}/predictions/${ID}`, () => HttpResponse.json({ ...high.body, items })),
      http.delete(`${apiBaseUrl}/dismissals/dis_01JDA1PB01`, () => problem(410, 'undo_window_expired')),
    );
    renderReport();
    await frameReady();
    await userEvent.click(
      await screen.findByRole('button', { name: `Undo marking ${firstLabel} as wrong` }, { timeout: 3000 }),
    );
    expect(await screen.findByText('Undo window has passed')).toBeInTheDocument();
    expect(await screen.findByText('Marked wrong · Test-only change')).toBeInTheDocument();
  });

  it('Undo of a dismissal that is gone (404) leaves the item cleared', async () => {
    const items = high.body.items.map((it, i) =>
      i === 0 ? { ...it, dismissed: { dismissalId: 'dis_01JDA1PB01', reason: 'test_only' } } : it,
    );
    server.use(
      http.get(`${apiBaseUrl}/predictions/${ID}`, () => HttpResponse.json({ ...high.body, items })),
      http.delete(`${apiBaseUrl}/dismissals/dis_01JDA1PB01`, () => problem(404, 'not_found')),
    );
    renderReport();
    await frameReady();
    await userEvent.click(
      await screen.findByRole('button', { name: `Undo marking ${firstLabel} as wrong` }, { timeout: 3000 }),
    );
    expect(await markButton()).toBeInTheDocument();
    expect(screen.queryByText('Marked wrong · Test-only change')).not.toBeInTheDocument();
  });
});
