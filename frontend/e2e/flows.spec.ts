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
