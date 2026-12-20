import { expect, test } from '@playwright/test';

import { open, PRED, REPO } from './support';

test('signed out → login → sign in returns to the page asked for', async ({ page }) => {
  await open(page, `/repos/${REPO}/prs`, 'E04:error-401');
  await expect(page).toHaveURL(/\/login\?returnTo=/);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await page.getByRole('button', { name: 'Sign in with GitHub' }).click();
  await expect(page).toHaveURL(new RegExp(`/repos/${REPO}/prs(\\?|$)`));
  await expect(page.getByRole('heading', { name: /pull requests/i })).toBeVisible();
});

test('click-through: repos → overview → PRs → PR → prediction → tabs → accuracy → settings', async ({
  page,
}) => {
  await open(page, '/');
  await expect(page).toHaveURL(/\/repos$/);
  await page.getByRole('link', { name: /storefront/ }).first().click();
  await expect(page).toHaveURL(new RegExp(`/repos/${REPO}(\\?|$)`));

  const nav = page.getByRole('navigation', { name: /repository/i }).first();
  await nav.getByRole('link', { name: 'Pull requests' }).click();
  await expect(page).toHaveURL(new RegExp(`/repos/${REPO}/prs`));
  await page.getByRole('link', { name: /#482/ }).first().click();
  await expect(page).toHaveURL(new RegExp(`/repos/${REPO}/prs/482`));

  await page.getByRole('link', { name: 'Open report' }).click();
  await expect(page).toHaveURL(new RegExp(`/predictions/${PRED}`));
  await page.getByRole('tab', { name: /^Unresolved/ }).click();
  await expect(page).toHaveURL(/tab=unresolved/);
  await page.getByRole('tab', { name: /^Graph/ }).click();
  await expect(page).toHaveURL(/tab=graph/);

  // Tab switches replace the history entry, so Back returns to the PR.
  await page.goBack();
  await expect(page).toHaveURL(new RegExp(`/repos/${REPO}/prs/482`));

  await open(page, `/repos/${REPO}`);
  await nav.getByRole('link', { name: 'Accuracy' }).click();
  await expect(page).toHaveURL(new RegExp(`/repos/${REPO}/accuracy`));
  await nav.getByRole('link', { name: /Settings/ }).click();
  await expect(page).toHaveURL(new RegExp(`/repos/${REPO}/settings`));
});

test('Mock panel: switching E05 to empty shows the empty repo list', async ({ page }) => {
  await open(page, '/repos');
  await expect(page.getByRole('link', { name: /storefront/ }).first()).toBeVisible();
  await page.keyboard.press('Control+Shift+M');
  const panel = page.getByRole('region', { name: 'Mock states' });
  await expect(panel).toBeVisible();
  await panel.getByLabel(/^E05 /).selectOption('empty');
  await expect(page.getByRole('heading', { name: /no repositories/i })).toBeVisible();
  await panel.getByRole('button', { name: 'Reset all' }).click();
  await expect(page.getByRole('link', { name: /storefront/ }).first()).toBeVisible();
});

test('keyboard: skip link first, then the shell in reading order', async ({ page }) => {
  await open(page, `/repos/${REPO}`);
  // The route writes its default search (?window=30d) first; wait for that before tabbing.
  await expect(page).toHaveURL(/window=30d/);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await page.keyboard.press('Tab');
  const skip = page.getByRole('link', { name: 'Skip to content' });
  await expect(skip).toBeFocused();
  await expect(skip).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(page.locator('#main')).toBeFocused();

  // From a fresh load: every stop is visible and has an accessible name.
  await page.reload();
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  const stops: string[] = [];
  for (let i = 0; i < 14; i++) {
    await page.keyboard.press('Tab');
    const focused = page.locator(':focus');
    await expect(focused).toBeVisible();
    const name = await focused.evaluate(
      (el) => el.getAttribute('aria-label') ?? (el.textContent ?? '').trim(),
    );
    expect(name, `tab stop ${i} has a name`).not.toBe('');
    stops.push(name);
  }
  expect(stops[0]).toBe('Skip to content');
  expect(stops.some((s) => /Pull requests/.test(s))).toBe(true);
});

test('a 401 from a page endpoint signs out once and stays on login (no redirect loop)', async ({ page }) => {
  await open(page, '/repos');
  await page.keyboard.press('Control+Shift+M');
  await page.getByRole('region', { name: 'Mock states' }).getByLabel(/^E05 /).selectOption('error-401');
  await expect(page).toHaveURL(/\/login\?returnTo=%2Frepos/);
  await expect(page.getByRole('button', { name: 'Sign in with GitHub' })).toBeVisible();
  await page.waitForTimeout(1500);
  await expect(page).toHaveURL(/\/login/);
});

test.describe('F1 · repo list and overview', () => {
  test('search and installation filter survive a reload', async ({ page }) => {
    await open(page, '/repos?installationId=inst_01JD8Y3A1B2C&q=store');
    await page.reload();
    await expect(page).toHaveURL(/installationId=inst_01JD8Y3A1B2C/);
    await expect(page).toHaveURL(/q=store/);
    await expect(page.getByRole('searchbox', { name: 'Search repositories' })).toHaveValue('store');
  });

  test('a click on empty space in a row opens the repo', async ({ page }) => {
    await open(page, '/repos');
    await page.locator('tbody tr').first().click({ position: { x: 4, y: 4 } });
    await expect(page).toHaveURL(new RegExp(`/repos/${REPO}`));
  });

  test('E05 is requested again while a repo is backfilling (polling, no reload)', async ({ page }) => {
    test.setTimeout(45_000);
    const listRequests: string[] = [];
    page.on('request', (r) => {
      if (new URL(r.url()).pathname === '/api/v1/repos') listRequests.push(r.url());
    });
    await open(page, '/repos', 'E05:backfilling');
    const first = listRequests.length;
    expect(first).toBeGreaterThan(0);
    await expect.poll(() => listRequests.length, { timeout: 20_000 }).toBeGreaterThan(first);
  });

  test('window selector writes ?window= and marks the choice', async ({ page }) => {
    await open(page, `/repos/${REPO}`);
    await page.getByRole('button', { name: '7d' }).click();
    await expect(page).toHaveURL(/window=7d/);
    await expect(page.getByRole('button', { name: '7d' })).toHaveAttribute('aria-pressed', 'true');
  });

  test('the risk trend toggles to a table by keyboard', async ({ page }) => {
    await open(page, `/repos/${REPO}`);
    const toggle = page.getByRole('button', { name: 'View as table' });
    await toggle.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('table', { name: 'Predictions per week by risk band' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'View as chart' })).toBeFocused();
  });
});
