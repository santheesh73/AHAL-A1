import AxeBuilder from '@axe-core/playwright';
import { expect, type Page } from '@playwright/test';

export const REPO = 'repo_01JD8Y6Q3W';
export const PRED = 'pred_01JDA1P9Q8';

/** `playwright.live.config.ts` sets this: the app talks to the seeded API (scripts/live-stack.sh), not MSW. */
export const LIVE = process.env.E2E_LIVE === '1';

/**
 * States the seeded mock world (`pnpm db:seed:mock-world`) serves for the ids these tests use:
 * PRED is E10 `high` with E11 `small`. Every other endpoint serves its default state.
 */
const SEEDED = new Set(['E10:high', 'E11:small']);

/** True when `mock` asks for a state the seeded API cannot serve: such a test is `@mock-only`. */
export function needsMocks(mock?: string): boolean {
  return (mock ?? '').split(',').some((s) => s !== '' && !SEEDED.has(s));
}

/** Tag for tests that need MSW states, the Mock panel or review screenshots (skipped by the live config). */
export const MOCK_ONLY = { tag: '@mock-only' } as const;

/**
 * Opens `path` with mock states applied (`?mock=E05:empty,…`); the app strips the param on start.
 * Live, the seeded states need no param; any other state fails here (tag the test `@mock-only`).
 */
export async function open(page: Page, path: string, mock?: string): Promise<void> {
  if (LIVE) {
    if (needsMocks(mock)) throw new Error(`${mock} needs MSW mocks: tag this test @mock-only`);
    mock = undefined;
  }
  const url = mock ? `${path}${path.includes('?') ? '&' : '?'}mock=${mock}` : path;
  await page.goto(url);
  await expect(page.locator('#main h1, #main h2').first()).toBeVisible({ timeout: 10_000 });
  await expect(page).not.toHaveURL(/[?&]mock=/);
  await settle(page);
}

/**
 * Waits until the app is idle: no requests in flight (MSW latency is 300–800 ms), and no skeleton
 * left after the 200 ms <Delayed> window, twice in a row (a lazy chunk can start another fetch).
 */
export async function settle(page: Page): Promise<void> {
  const skeletons = page.locator('[data-slot="skeleton"], [aria-busy="true"]');
  for (let quiet = 0; quiet < 2;) {
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(250);
    if ((await skeletons.count()) === 0) quiet++;
    else {
      quiet = 0;
      await expect(skeletons).toHaveCount(0, { timeout: 10_000 });
    }
  }
}

/** Hides dev-only overlays (Mock panel button, Query devtools) so review screenshots show the app. */
export async function hideDevOverlays(page: Page): Promise<void> {
  await page.addStyleTag({
    content: '[data-dev-only], .tsqd-parent-container { display: none !important; }',
  });
}

/** WCAG 2.1 A/AA rules only (kickoff §3.6). The Mock panel and devtools are dev-only and excluded. */
export async function expectNoAxeViolations(page: Page): Promise<void> {
  // Contrast is measured on what is painted: wait for fades (toasts, dialogs) to finish.
  // Infinite ones (spinners) never end and are skipped.
  await page.waitForFunction(() =>
    document
      .getAnimations()
      .every((a) => a.playState !== 'running' || a.effect?.getTiming().iterations === Infinity),
  );
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .exclude('[data-dev-only]')
    .exclude('.tsqd-parent-container')
    .analyze();
  const summary = results.violations.map(
    (v) => `${v.id} (${v.impact ?? 'n/a'}): ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`,
  );
  expect(summary, 'axe violations').toEqual([]);
}
