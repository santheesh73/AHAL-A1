import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { delay, http, HttpResponse } from 'msw';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import repoBody from '../../../shared/contracts/mocks/E06/default.json';
import notEligible from '../../../shared/contracts/mocks/E14/not-eligible.json';
import settings from '../../../shared/contracts/mocks/E15/default.json';
import gateNotMet from '../../../shared/contracts/mocks/E16/gate-not-met.json';
import invalid from '../../../shared/contracts/mocks/errors/422.json';

import { apiBaseUrl } from '@/lib/env';
import { createAppRouter } from '@/lib/router';
import { server } from '@/mocks/server';
import { testQueryClient } from '@/test/render';
import { LOAD_ROUTES_MS, loadRoutes } from '@/test/routes';

const REPO = settings.body.repoId;
const url = `${apiBaseUrl}/repos/${REPO}/settings`;
const ETAG = settings.headers.ETag;

const problem = (status: number, code: string, extra: Record<string, unknown> = {}) =>
  HttpResponse.json(
    { type: 'about:blank', title: code, status, code, detail: code, instance: '/', requestId: 'r', ...extra },
    { status },
  );

function renderSettings() {
  const queryClient = testQueryClient();
  const router = createAppRouter(queryClient, createMemoryHistory({ initialEntries: [`/repos/${REPO}/settings`] }));
  render(<RouterProvider router={router} />);
  return { router, queryClient };
}

/** PATCH bodies and If-Match headers. */
function patchLog() {
  const calls: { body: unknown; ifMatch: string | null }[] = [];
  server.events.on('request:start', ({ request }) => {
    if (request.method !== 'PATCH') return;
    const ifMatch = request.headers.get('if-match');
    void request.clone().json().then((body) => calls.push({ body, ifMatch }));
  });
  return calls;
}

const form = () => screen.findByRole('form', { name: 'Repository settings' }, { timeout: 3000 });
const save = () => screen.getByRole('button', { name: 'Save changes' });
const threshold = () => screen.getByRole('spinbutton', { name: 'Comment threshold' });
const setNumber = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } });

beforeAll(() => loadRoutes('/_authed/repos/$repoId/settings'), LOAD_ROUTES_MS);

describe('S9 settings', () => {
  it('shows the E15 values, the threshold preview and usage; Save waits for a change', async () => {
    renderSettings();
    await form();
    expect(screen.getByRole('radio', { name: 'Advisory' })).toBeChecked();
    expect(threshold()).toHaveValue(30);
    expect(screen.getByText('PRs scoring below 30 get a check but no comment.')).toBeInTheDocument();
    expect(screen.getByText('212 of 600 compute minutes used this month')).toBeInTheDocument();
    expect(screen.getByText(/Sends computed facts \(symbol names, file paths, scores\)/)).toBeInTheDocument();
    expect(screen.getByText(/Last updated by shreekumar-b/)).toBeInTheDocument();
    expect(save()).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Discard' })).toBeDisabled();
  });

  it('saves only the changed fields with If-Match, then is clean again', async () => {
    const calls = patchLog();
    renderSettings();
    await form();
    await userEvent.click(screen.getByRole('radio', { name: 'Required for High' }));
    setNumber(threshold(), '40');
    expect(screen.getByText('PRs scoring below 40 get a check but no comment.')).toBeInTheDocument();
    await userEvent.click(save());
    await waitFor(() => expect(calls).toEqual([{ body: { mode: 'required_high', commentThreshold: 40 }, ifMatch: ETAG }]));
    expect(await screen.findByText('Settings saved')).toBeInTheDocument();
    await waitFor(() => expect(save()).toBeDisabled());
  });

  it('sends budget with only its changed key', async () => {
    const calls = patchLog();
    renderSettings();
    await form();
    await userEvent.click(screen.getByRole('switch', { name: 'LLM summary' }));
    setNumber(screen.getByRole('spinbutton', { name: 'LLM tokens' }), '200000');
    await userEvent.click(save());
    await waitFor(() =>
      expect(calls[0]?.body).toEqual({ llmSummary: true, budget: { llmTokensPerMonth: 200000 } }),
    );
  });

  it('Discard returns to the saved values', async () => {
    renderSettings();
    await form();
    setNumber(threshold(), '55');
    await userEvent.click(screen.getByRole('button', { name: 'Discard' }));
    await waitFor(() => expect(threshold()).toHaveValue(30));
    expect(save()).toBeDisabled();
  });

  it('applies the contract rules before sending: ranges and LLM summary needs tokens', async () => {
    const calls = patchLog();
    renderSettings();
    await form();
    setNumber(threshold(), '101');
    expect(await screen.findByText('Enter a whole number from 0 to 100.')).toBeInTheDocument();
    expect(threshold()).toHaveAttribute('aria-invalid', 'true');
    setNumber(threshold(), '30');
    setNumber(screen.getByRole('spinbutton', { name: 'Compute minutes' }), '10');
    expect(await screen.findByText('Enter a whole number from 60 to 100,000.')).toBeInTheDocument();
    setNumber(screen.getByRole('spinbutton', { name: 'Compute minutes' }), '600');
    await userEvent.click(screen.getByRole('switch', { name: 'LLM summary' }));
    expect(await screen.findByText('LLM summary needs a token budget above 0.')).toBeInTheDocument();
    await userEvent.click(save());
    expect(calls).toEqual([]);
  });

  it('409 gate_not_met shows the detail on the switch', async () => {
    server.use(http.patch(url, () => HttpResponse.json(gateNotMet.body, { status: 409 })));
    renderSettings();
    await form();
    await userEvent.click(screen.getByRole('switch', { name: 'Enforce test selection' }));
    await userEvent.click(save());
    const message = await screen.findByText(gateNotMet.body.detail);
    expect(screen.getByRole('switch', { name: 'Enforce test selection' })).toHaveAccessibleDescription(
      expect.stringContaining(gateNotMet.body.detail) as string,
    );
    expect(message).toBeInTheDocument();
  });

  /** E15 as v3, then as `other` (v4) once a save was refused with 412. */
  const changedByOther = (other: Partial<typeof settings.body>) => {
    let changed = false;
    server.use(
      http.get(url, () =>
        HttpResponse.json(
          { ...settings.body, ...(changed ? other : {}) },
          { headers: { ETag: `"settings-${REPO}-v${changed ? 4 : 3}"` } },
        ),
      ),
      http.patch(url, ({ request }) => {
        if (request.headers.get('if-match') === `"settings-${REPO}-v4"`)
          return HttpResponse.json({ ...settings.body, ...other });
        changed = true;
        return problem(412, 'precondition_failed');
      }),
    );
  };
  const reload = async () => {
    const dialog = await screen.findByRole('alertdialog', { name: 'Settings changed' });
    expect(dialog).toHaveAccessibleDescription(
      'Someone else changed these settings. Reload to see their changes. Your edits are kept.',
    );
    await userEvent.click(within(dialog).getByRole('button', { name: 'Reload' }));
  };

  it('412: Reload shows the other change, keeps the edit and saves it with the new ETag', async () => {
    changedByOther({ mode: 'required_high' });
    const calls = patchLog();
    renderSettings();
    await form();
    setNumber(threshold(), '60');
    await userEvent.click(save());
    await reload();
    await waitFor(() => expect(screen.getByRole('radio', { name: 'Required for High' })).toBeChecked());
    expect(threshold()).toHaveValue(60);
    const notice = screen.getByText(/latest settings with your unsaved changes on top/);
    expect(screen.queryByText(/Someone else saved/)).not.toBeInTheDocument();

    await userEvent.click(save());
    await waitFor(() => expect(calls).toHaveLength(2));
    // Only the user's own change: the other person's stays.
    expect(calls[1]).toEqual({ body: { commentThreshold: 60 }, ifMatch: `"settings-${REPO}-v4"` });
    await waitFor(() => expect(notice).not.toBeInTheDocument());
  });

  it('412 on the same field: says what was saved; Discard takes it', async () => {
    changedByOther({ commentThreshold: 45 });
    renderSettings();
    await form();
    setNumber(threshold(), '60');
    await userEvent.click(save());
    await reload();
    await waitFor(() =>
      expect(threshold()).toHaveAccessibleDescription(/Someone else saved 45\. Saving replaces it with your value\./),
    );
    expect(threshold()).toHaveValue(60);
    await userEvent.click(screen.getByRole('button', { name: 'Discard' }));
    await waitFor(() => expect(threshold()).toHaveValue(45));
    expect(save()).toBeDisabled();
    expect(screen.queryByText(/Someone else saved/)).not.toBeInTheDocument();
  });

  it('a conflict note stays through a second 412, and goes once the form took newer settings', async () => {
    let current = settings.body;
    let version = 3;
    const someoneElseSaves = (patch: Partial<typeof settings.body>) => {
      current = { ...current, ...patch };
      version += 1;
    };
    const etag = () => `"settings-${REPO}-v${version}"`;
    server.use(
      http.get(url, () => HttpResponse.json(current, { headers: { ETag: etag() } })),
      http.patch(url, ({ request }) =>
        request.headers.get('if-match') === etag() ? HttpResponse.json(current) : problem(412, 'precondition_failed'),
      ),
    );
    const { queryClient } = renderSettings();
    await form();
    setNumber(threshold(), '60');
    someoneElseSaves({ commentThreshold: 45 });
    await userEvent.click(save());
    await reload();
    expect(await screen.findByText(/^Someone else saved 45\./)).toBeInTheDocument();
    someoneElseSaves({ mode: 'required_high' });
    await userEvent.click(save());
    await reload();
    await waitFor(() => expect(screen.getByRole('radio', { name: 'Required for High' })).toBeChecked());
    expect(screen.getByText(/^Someone else saved 45\./)).toBeInTheDocument();

    setNumber(threshold(), '45');
    await waitFor(() => expect(save()).toBeDisabled());
    someoneElseSaves({ commentThreshold: 50 });
    await act(() => queryClient.refetchQueries());
    await waitFor(() => expect(threshold()).toHaveValue(50));
    setNumber(threshold(), '60');
    await waitFor(() => expect(save()).toBeEnabled());
    expect(screen.queryByText(/^Someone else saved/)).not.toBeInTheDocument();
  });

  it('412: the same new value on both sides is no conflict', async () => {
    changedByOther({ mode: 'required_high', commentThreshold: 60 });
    renderSettings();
    await form();
    setNumber(threshold(), '60');
    await userEvent.click(save());
    await reload();
    // Both saved 60: nothing is left to save.
    await waitFor(() => expect(screen.getByRole('radio', { name: 'Required for High' })).toBeChecked());
    expect(threshold()).toHaveValue(60);
    expect(save()).toBeDisabled();
    expect(screen.queryByText(/Someone else saved/)).not.toBeInTheDocument();
  });

  it.each([
    ['a new top-level field', { ...settings.body, newField: 1 }],
    ['a new nested field', { ...settings.body, usage: { ...settings.body.usage, newField: 1 } }],
    ['a new mode', { ...settings.body, mode: 'newer_mode' }],
  ])('saves other fields when E15 has %s this build does not know', async (_name, body) => {
    server.use(http.get(url, () => HttpResponse.json(body, { headers: { ETag: ETAG } })));
    const calls = patchLog();
    renderSettings();
    await form();
    setNumber(threshold(), '35');
    await userEvent.click(save());
    await waitFor(() => expect(calls).toEqual([{ body: { commentThreshold: 35 }, ifMatch: ETAG }]));
  });

  it('Discard after a background refetch shows the newer settings and saves with their ETag', async () => {
    let version = 3;
    server.use(
      http.get(url, () =>
        HttpResponse.json(
          { ...settings.body, commentThreshold: version === 3 ? 30 : 45 },
          { headers: { ETag: `"settings-${REPO}-v${version}"` } },
        ),
      ),
    );
    const calls = patchLog();
    const { queryClient } = renderSettings();
    await form();
    setNumber(threshold(), '60');
    version = 4;
    await queryClient.refetchQueries();
    // The edit is kept while the refetch lands.
    expect(threshold()).toHaveValue(60);
    await userEvent.click(screen.getByRole('button', { name: 'Discard' }));
    await waitFor(() => expect(threshold()).toHaveValue(45));
    setNumber(threshold(), '50');
    await userEvent.click(save());
    await waitFor(() => expect(calls).toEqual([{ body: { commentThreshold: 50 }, ifMatch: `"settings-${REPO}-v4"` }]));
  });

  it('sends no If-Match when E15 had no ETag', async () => {
    server.use(http.get(url, () => HttpResponse.json(settings.body)));
    const calls = patchLog();
    renderSettings();
    await form();
    setNumber(threshold(), '35');
    await userEvent.click(save());
    await waitFor(() => expect(calls).toEqual([{ body: { commentThreshold: 35 }, ifMatch: null }]));
  });

  it('a failed Reload keeps the 412 dialog open and the edits', async () => {
    let failGet = false;
    server.use(
      http.get(url, () =>
        failGet ? problem(500, 'internal') : HttpResponse.json(settings.body, { headers: { ETag: ETAG } }),
      ),
      http.patch(url, () => {
        failGet = true;
        return problem(412, 'precondition_failed');
      }),
    );
    renderSettings();
    await form();
    setNumber(threshold(), '60');
    await userEvent.click(save());
    const dialog = await screen.findByRole('alertdialog', { name: 'Settings changed' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Reload' }));
    expect(await screen.findByText(/Something went wrong|internal/i)).toBeInTheDocument();
    expect(screen.getByRole('alertdialog', { name: 'Settings changed' })).toBeInTheDocument();
    // The modal hides the form from the accessibility tree; the edit is still there behind it.
    expect(screen.getByRole('spinbutton', { name: 'Comment threshold', hidden: true })).toHaveValue(60);
  });

  it.each([
    ['stored all the same', true],
    ['not stored', false],
  ])('no answer to a save in time, %s: shows what the API has', async (_name, stored) => {
    let current: object = settings.body;
    let patches = 0;
    server.use(
      http.get(url, () => HttpResponse.json(current, { headers: { ETag: ETAG } })),
      http.patch(url, () => {
        patches += 1;
        if (stored) current = { ...settings.body, commentThreshold: 60 };
        return delay('infinite');
      }),
    );
    renderSettings();
    await form();
    setNumber(threshold(), '60');
    await waitFor(() => expect(save()).toBeEnabled());
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      fireEvent.click(save());
      await waitFor(() => expect(patches).toBe(1));
      await act(() => vi.advanceTimersByTimeAsync(30_500));
      if (stored) {
        await waitFor(() => expect(save()).toBeDisabled());
        expect((await screen.findAllByText('Settings saved')).length).toBeGreaterThan(0);
      } else {
        expect(await screen.findByText(/^No answer in time\. Your changes are not saved yet\./)).toBeInTheDocument();
        expect(save()).toBeEnabled();
      }
      expect(threshold()).toHaveValue(60);
      // A next edit does not blame someone else for the user's own save.
      setNumber(threshold(), '70');
      await waitFor(() => expect(save()).toBeEnabled());
      expect(screen.queryByText(/Someone else saved/)).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('422 maps errors[].path to the field', async () => {
    server.use(http.patch(url, () => HttpResponse.json(invalid.body, { status: 422 })));
    renderSettings();
    await form();
    setNumber(threshold(), '35');
    await userEvent.click(save());
    expect(await screen.findByText(invalid.body.errors[0]!.message)).toBeInTheDocument();
    expect(threshold()).toHaveAttribute('aria-invalid', 'true');
  });

  it('403 on save turns the form read-only with the banner', async () => {
    server.use(http.patch(url, () => problem(403, 'forbidden')));
    renderSettings();
    await form();
    setNumber(threshold(), '35');
    await userEvent.click(save());
    expect(await screen.findByText('Only repo admins and maintainers can change settings.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save changes' })).not.toBeInTheDocument();
    expect(threshold()).toBeDisabled();
    // The unsaved edit is not left on screen as if it were stored.
    expect(threshold()).toHaveValue(30);
  });

  it('non-admins get a read-only form', async () => {
    server.use(
      http.get(`${apiBaseUrl}/repos/${REPO}`, () =>
        HttpResponse.json({ ...repoBody.body, permissions: { canAdmin: false } }),
      ),
    );
    renderSettings();
    await form();
    expect(await screen.findByText('Only repo admins and maintainers can change settings.')).toBeInTheDocument();
    expect(threshold()).toBeDisabled();
    expect(screen.getByRole('switch', { name: 'LLM summary' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Save changes' })).not.toBeInTheDocument();
  });

  it('enforced test selection is disabled with the E14 reason when not eligible', async () => {
    server.use(
      http.get(url, () =>
        HttpResponse.json({ ...settings.body, enforceTestSelectionEligible: false }, { headers: { ETag: ETAG } }),
      ),
      http.get(`${apiBaseUrl}/repos/${REPO}/accuracy`, () => HttpResponse.json(notEligible.body)),
    );
    renderSettings();
    await form();
    expect(screen.getByRole('switch', { name: 'Enforce test selection' })).toBeDisabled();
    expect(await screen.findByText(/Not available yet: Test-selection recall 0.92 < 0.95/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'See accuracy' })).toHaveAttribute('href', `/repos/${REPO}/accuracy`);
  });

  it('asks before leaving with unsaved changes', async () => {
    const { router } = renderSettings();
    await form();
    setNumber(threshold(), '50');
    await userEvent.click(screen.getAllByRole('link', { name: 'Pull requests' })[0]!);
    const dialog = await screen.findByRole('alertdialog', { name: 'Discard unsaved changes?' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Stay' }));
    expect(router.state.location.pathname).toBe(`/repos/${REPO}/settings`);
    expect(threshold()).toHaveValue(50);
    await userEvent.click(screen.getAllByRole('link', { name: 'Pull requests' })[0]!);
    await userEvent.click(
      within(await screen.findByRole('alertdialog', { name: 'Discard unsaved changes?' })).getByRole('button', {
        name: 'Discard changes',
      }),
    );
    await waitFor(() => expect(router.state.location.pathname).toBe(`/repos/${REPO}/prs`));
  });
});
