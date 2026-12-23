// Live only (playwright.live.config.ts): what the mocks cannot show. Real GitHub OAuth redirects through
// the backend's fake GitHub, the session cookie, X-CSRF-Token on every mutation, and a real 412 from a
// stale If-Match. Each test restores the seeded data it changes.
import { expect, type Page, test } from '@playwright/test';

import { open, PRED, REPO } from './support';

const LIVE_ONLY = { tag: '@live-only' } as const;

const API = process.env.VITE_API_BASE_URL ?? 'http://localhost:4000';

/** E04's CSRF token for this page's session (page.request shares the browser's cookies). */
const csrfOf = async (page: Page) => {
  const me = (await (await page.request.get(`${API}/api/v1/me`)).json()) as { csrfToken: string };
  return me.csrfToken;
};

test.describe('live API', () => {
  test.describe('signed out', () => {
    test.use({ storageState: { cookies: [], origins: [] } });

    test(
      'sign in through GitHub OAuth returns to the page asked for; log out ends the session',
      LIVE_ONLY,
      async ({ page }) => {
        await page.goto(`/repos/${REPO}/prs`);
        await expect(page).toHaveURL(/\/login\?returnTo=/);
        await page.getByRole('button', { name: 'Sign in with GitHub' }).click();
        await expect(page).toHaveURL(new RegExp(`/repos/${REPO}/prs(\\?|$)`), { timeout: 20_000 });
        await expect(page.getByRole('heading', { name: /pull requests/i })).toBeVisible();
        const cookies = await page.context().cookies(API);
        const session = cookies.find((c) => c.name === 'ahal_session');
        expect(session).toMatchObject({ httpOnly: true, sameSite: 'Lax' });

        await page.getByRole('button', { name: /Account menu for/ }).click();
        await page.getByRole('menuitem', { name: 'Log out' }).click();
        await expect(page).toHaveURL(/\/login/);
        await page.goto(`/repos/${REPO}`);
        await expect(page).toHaveURL(/\/login\?returnTo=/);
      },
    );
  });

  test('a log out that fails keeps the user signed in and says so', LIVE_ONLY, async ({ page }) => {
    await open(page, `/repos/${REPO}/prs`);
    await page.route('**/api/v1/auth/logout', (route) => route.abort());
    await page.getByRole('button', { name: /Account menu for/ }).click();
    await page.getByRole('menuitem', { name: 'Log out' }).click();
    await expect(page.getByText('Could not sign you out. Try again.')).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`/repos/${REPO}/prs`));
    await expect(page.getByRole('heading', { name: /pull requests/i })).toBeVisible();
  });

  test(
    'another user signing in from a second tab reloads the page, unsaved edits or not',
    LIVE_ONLY,
    async ({ page }) => {
      await open(page, `/repos/${REPO}/settings`);
      const threshold = page.getByRole('spinbutton', { name: 'Comment threshold' });
      const saved = await threshold.inputValue();
      await threshold.fill('77');
      const prompts: string[] = [];
      page.on('dialog', (d) => {
        prompts.push(d.type());
        void d.dismiss(); // "Stay on the page" would keep the first user's form
      });
      const patches: string[] = [];
      page.on('request', (r) => {
        if (r.method() === 'PATCH') patches.push(r.url());
      });
      await page.route('**/api/v1/me', async (route) => {
        const response = await route.fetch();
        const me = (await response.json()) as { user: Record<string, unknown> };
        me.user = { ...me.user, id: 'usr_second', githubLogin: 'second-user' };
        await route.fulfill({ response, json: me });
      });
      await page.route('**/api/v1/repos/*/settings', (route) =>
        route.request().method() === 'PATCH'
          ? route.fulfill({
              status: 403,
              contentType: 'application/problem+json',
              headers: {
                'Access-Control-Allow-Origin': new URL(page.url()).origin,
                'Access-Control-Allow-Credentials': 'true',
              },
              json: { type: 'about:blank', title: 'CSRF', status: 403, code: 'csrf_failed', detail: '', instance: '/', requestId: 'r' },
            })
          : route.continue(),
      );
      const reloaded = page.waitForEvent('load');
      await page.getByRole('button', { name: 'Save changes' }).click();
      await reloaded;
      await expect(page.getByRole('button', { name: 'Account menu for second-user' })).toBeVisible();
      await expect(threshold).toHaveValue(saved);
      expect(prompts).toEqual([]);
      expect(patches).toHaveLength(1);
    },
  );

  test('Mark as wrong and Undo send X-CSRF-Token from /me', LIVE_ONLY, async ({ page }) => {
    await open(page, `/predictions/${PRED}`);
    const token = await csrfOf(page);
    expect(token).toBeTruthy();
    const mutations: { method: string; csrf?: string; status?: number }[] = [];
    page.on('response', (r) => {
      const m = r.request().method();
      if (m === 'POST' || m === 'DELETE')
        mutations.push({
          method: m,
          csrf: r.request().headers()['x-csrf-token'],
          status: r.status(),
        });
    });
    await page.getByRole('button', { name: 'Mark as wrong: POST /checkout' }).click();
    const dialog = page.getByRole('dialog', { name: 'Mark as wrong' });
    await dialog.getByRole('radio', { name: 'Not relevant' }).click();
    await dialog.getByRole('button', { name: 'Mark as wrong' }).click();
    const undo = page.getByRole('button', { name: 'Undo marking POST /checkout as wrong' });
    await expect(undo).not.toHaveAttribute('aria-disabled', 'true');
    // Survives a reload: the dismissal is stored.
    await page.reload();
    await expect(page.getByText('Marked wrong · Not relevant')).toBeVisible();
    await undo.click();
    await expect(page.getByRole('button', { name: 'Mark as wrong: POST /checkout' })).toBeVisible();
    await expect.poll(() => mutations.length).toBe(2);
    expect(mutations).toEqual([
      { method: 'POST', csrf: token, status: 201 },
      { method: 'DELETE', csrf: token, status: 204 },
    ]);
  });

  test(
    'a save with a stale If-Match gets the real 412; Reload shows the other value and keeps the edit',
    LIVE_ONLY,
    async ({ page, context }) => {
      await open(page, `/repos/${REPO}/settings`);
      const other = await context.newPage();
      await open(other, `/repos/${REPO}/settings`);
      const threshold = (p: Page) => p.getByRole('spinbutton', { name: 'Comment threshold' });
      const save = (p: Page) => p.getByRole('button', { name: 'Save changes' });

      await threshold(other).fill('55');
      await save(other).click();
      await expect(other.getByText('Settings saved')).toBeVisible();

      await threshold(page).fill('40');
      await save(page).click();
      const dialog = page.getByRole('alertdialog', { name: 'Settings changed' });
      await expect(dialog).toBeVisible();
      await dialog.getByRole('button', { name: 'Reload' }).click();
      await expect(page.getByText('Someone else saved 55. Saving replaces it with your value.')).toBeVisible();
      await expect(threshold(page)).toHaveValue('40');

      // Restore the seeded value with the fresh ETag.
      await threshold(page).fill('30');
      await save(page).click();
      await expect(page.getByText('Settings saved')).toBeVisible();
      await other.close();
    },
  );
});
