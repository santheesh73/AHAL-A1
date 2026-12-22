import type { Page } from '@playwright/test';

import { PRED, REPO } from './support';

/** Every F0 route (spec §4), with the mock states that show its main variants. */
export interface RouteState {
  name: string;
  path: string;
  mock?: string;
  /** Milestone whose screens this state belongs to (screenshots go to e2e/screenshots/<milestone>/). */
  milestone?: 'F1' | 'F2' | 'F3' | 'F4' | 'F5' | 'F6';
  /** Extra steps after the page settles (for example opening a toggle). */
  after?: (page: Page) => Promise<void>;
  /** `after` stores data (a real dismissal on the live API): the state is checked on mocks only. */
  writes?: boolean;
}

export const ROUTES: RouteState[] = [
  { name: 'login', path: '/login', mock: 'E04:error-401' },
  { name: 'login-error', path: '/login?error=access_denied', mock: 'E04:error-401' },
  { name: 'repos', path: '/repos', milestone: 'F1' },
  { name: 'repos-backfilling', path: '/repos', mock: 'E05:backfilling', milestone: 'F1' },
  { name: 'repos-empty', path: '/repos', mock: 'E05:empty', milestone: 'F1' },
  { name: 'repos-low-history', path: '/repos', mock: 'E05:low-history', milestone: 'F1' },
  { name: 'repos-backfill-failed', path: '/repos', mock: 'E05:backfill-failed', milestone: 'F1' },
  { name: 'repos-no-installations', path: '/repos', mock: 'E04:no-installations', milestone: 'F1' },
  { name: 'repos-500', path: '/repos', mock: 'E05:error-500', milestone: 'F1' },
  { name: 'overview', path: `/repos/${REPO}`, milestone: 'F1' },
  {
    name: 'overview-table',
    path: `/repos/${REPO}`,
    milestone: 'F1',
    after: async (page) => {
      await page
        .getByRole('region', { name: 'Risk trend' })
        .getByRole('button', { name: 'View as table' })
        .click();
      await page.getByRole('table', { name: 'Predictions per week by risk band' }).waitFor();
    },
  },
  {
    name: 'overview-backfilling',
    path: `/repos/${REPO}`,
    mock: 'E07:backfilling',
    milestone: 'F1',
  },
  { name: 'overview-no-data', path: `/repos/${REPO}`, mock: 'E07:no-data', milestone: 'F1' },
  { name: 'prs', path: `/repos/${REPO}/prs`, milestone: 'F2' },
  {
    name: 'prs-mixed-status',
    path: `/repos/${REPO}/prs?state=all`,
    mock: 'E08:mixed-status',
    milestone: 'F2',
  },
  { name: 'prs-empty', path: `/repos/${REPO}/prs`, mock: 'E08:empty', milestone: 'F2' },
  {
    name: 'prs-filtered',
    path: `/repos/${REPO}/prs?state=all&band=high,medium&status=completed,partial&q=price&sort=risk`,
    milestone: 'F2',
  },
  { name: 'prs-500', path: `/repos/${REPO}/prs`, mock: 'E08:error-500', milestone: 'F2' },
  { name: 'pr', path: `/repos/${REPO}/prs/482`, milestone: 'F2' },
  { name: 'pr-404', path: `/repos/${REPO}/prs/482`, mock: 'E09:error-404', milestone: 'F2' },
  { name: 'pr-500', path: `/repos/${REPO}/prs/482`, mock: 'E09:error-500', milestone: 'F2' },
  { name: 'prediction', path: `/predictions/${PRED}`, mock: 'E10:high', milestone: 'F2' },
  ...(
    [
      'medium',
      'low',
      'partial',
      'over-budget',
      'low-history',
      'with-summary',
      'zero-unresolved',
    ] as const
  ).map((state): RouteState => ({
    name: `prediction-${state}`,
    path: `/predictions/${PRED}`,
    mock: `E10:${state}`,
    milestone: 'F2',
  })),
  {
    name: 'prediction-evidence',
    path: `/predictions/${PRED}`,
    mock: 'E10:high',
    milestone: 'F2',
    after: async (page) => {
      await page
        .getByRole('button', { name: /Show evidence for/ })
        .first()
        .click();
      await page.getByRole('list', { name: 'Evidence path' }).waitFor();
    },
  },
  {
    name: 'prediction-tests',
    path: `/predictions/${PRED}?tab=tests`,
    mock: 'E10:high',
    milestone: 'F2',
  },
  {
    name: 'prediction-gaps',
    path: `/predictions/${PRED}?tab=gaps`,
    mock: 'E10:high',
    milestone: 'F2',
  },
  {
    name: 'prediction-unresolved',
    path: `/predictions/${PRED}?tab=unresolved`,
    mock: 'E10:partial',
    milestone: 'F2',
  },
  {
    name: 'prediction-unresolved-zero',
    path: `/predictions/${PRED}?tab=unresolved`,
    mock: 'E10:zero-unresolved',
    milestone: 'F2',
  },
  { name: 'prediction-404', path: `/predictions/${PRED}`, mock: 'E10:error-404', milestone: 'F2' },
  { name: 'prediction-500', path: `/predictions/${PRED}`, mock: 'E10:error-500', milestone: 'F2' },
  {
    name: 'prediction-graph',
    path: `/predictions/${PRED}?tab=graph`,
    mock: 'E10:high',
    milestone: 'F3',
  },
  {
    name: 'graph-large',
    path: `/predictions/${PRED}?tab=graph`,
    mock: 'E10:high,E11:large',
    milestone: 'F3',
  },
  {
    name: 'graph-truncated',
    path: `/predictions/${PRED}?tab=graph`,
    mock: 'E10:high,E11:truncated',
    milestone: 'F3',
  },
  {
    name: 'graph-list',
    path: `/predictions/${PRED}?tab=graph&view=list`,
    mock: 'E10:high',
    milestone: 'F3',
  },
  {
    name: 'graph-details',
    path: `/predictions/${PRED}?tab=graph&node=item_01JDA1PA01`,
    mock: 'E10:high',
    milestone: 'F3',
  },
  {
    name: 'graph-search',
    path: `/predictions/${PRED}?tab=graph&q=checkout`,
    mock: 'E10:high',
    milestone: 'F3',
  },
  {
    name: 'graph-500',
    path: `/predictions/${PRED}?tab=graph`,
    mock: 'E10:high,E11:error-500',
    milestone: 'F3',
  },
  { name: 'accuracy', path: `/repos/${REPO}/accuracy`, milestone: 'F5' },
  {
    name: 'accuracy-tables',
    path: `/repos/${REPO}/accuracy`,
    milestone: 'F5',
    after: async (page) => {
      // Each click renames its button, so always take the first one left.
      const toggles = page.getByRole('button', { name: 'View as table' });
      await toggles.first().waitFor();
      while ((await toggles.count()) > 0) await toggles.first().click();
    },
  },
  {
    name: 'accuracy-no-backtest',
    path: `/repos/${REPO}/accuracy`,
    mock: 'E14:no-backtest',
    milestone: 'F5',
  },
  {
    name: 'accuracy-not-eligible',
    path: `/repos/${REPO}/accuracy`,
    mock: 'E14:not-eligible',
    milestone: 'F5',
  },
  { name: 'accuracy-500', path: `/repos/${REPO}/accuracy`, mock: 'E14:error-500', milestone: 'F5' },
  { name: 'settings', path: `/repos/${REPO}/settings`, milestone: 'F4' },
  {
    name: 'settings-not-eligible',
    path: `/repos/${REPO}/settings`,
    mock: 'E15:non-admin,E14:not-eligible',
    milestone: 'F4',
  },
  {
    name: 'settings-dirty',
    path: `/repos/${REPO}/settings`,
    milestone: 'F4',
    after: async (page) => {
      await page.getByRole('radio', { name: 'Required for High' }).click();
      await page.getByRole('spinbutton', { name: 'Comment threshold' }).fill('45');
    },
  },
  {
    name: 'settings-invalid',
    path: `/repos/${REPO}/settings`,
    milestone: 'F4',
    after: async (page) => {
      await page.getByRole('spinbutton', { name: 'Comment threshold' }).fill('101');
      await page.getByRole('switch', { name: 'LLM summary' }).click();
      await page.getByText('LLM summary needs a token budget above 0.').waitFor();
    },
  },
  {
    name: 'settings-gate-not-met',
    path: `/repos/${REPO}/settings`,
    mock: 'E16:gate-not-met',
    milestone: 'F4',
    after: async (page) => {
      await page.getByRole('switch', { name: 'Enforce test selection' }).click();
      await page.getByRole('button', { name: 'Save changes' }).click();
      await page.getByText(/Enforced test selection needs a completed backtest/).waitFor();
    },
  },
  {
    name: 'settings-unsaved-dialog',
    path: `/repos/${REPO}/settings`,
    milestone: 'F4',
    after: async (page) => {
      await page.getByRole('spinbutton', { name: 'Comment threshold' }).fill('45');
      await page.getByRole('link', { name: 'Pull requests' }).first().click();
      await page.getByRole('alertdialog', { name: 'Discard unsaved changes?' }).waitFor();
    },
  },
  { name: 'settings-500', path: `/repos/${REPO}/settings`, mock: 'E15:error-500', milestone: 'F4' },
  {
    name: 'dismiss-dialog',
    path: `/predictions/${PRED}`,
    mock: 'E10:high',
    milestone: 'F4',
    after: async (page) => {
      await page.getByRole('button', { name: 'Mark as wrong: POST /checkout' }).click();
      const dialog = page.getByRole('dialog', { name: 'Mark as wrong' });
      await dialog.getByRole('radio', { name: 'Other' }).click();
      await dialog.getByRole('button', { name: 'Mark as wrong' }).click();
      await dialog.getByText('Add a note to explain "Other".').waitFor();
    },
  },
  {
    name: 'prediction-dismissed',
    path: `/predictions/${PRED}`,
    mock: 'E10:high',
    milestone: 'F4',
    writes: true,
    after: async (page) => {
      await page.getByRole('button', { name: 'Mark as wrong: POST /checkout' }).click();
      const dialog = page.getByRole('dialog', { name: 'Mark as wrong' });
      await dialog.getByRole('radio', { name: 'Dynamic dispatch' }).click();
      await dialog.getByRole('button', { name: 'Mark as wrong' }).click();
      await page.getByText('Marked as wrong', { exact: true }).waitFor();
    },
  },
  // F6: onboarding card, overview trends, virtualised 500-node List view.
  {
    name: 'overview-get-started',
    path: `/repos/${REPO}`,
    mock: 'E14:no-backtest',
    milestone: 'F6',
  },
  {
    name: 'overview-trends-tables',
    path: `/repos/${REPO}`,
    milestone: 'F6',
    after: async (page) => {
      const toggle = page
        .getByRole('region', { name: 'Trends over time' })
        .getByRole('button', { name: 'View as table' })
        .first();
      // Each click turns its button into "View as chart", so take the first one left each time.
      for (let i = 0; i < 2; i++) await toggle.click();
      await page.getByRole('table', { name: 'UNRESOLVED rate by week' }).waitFor();
    },
  },
  { name: 'overview-trends-500', path: `/repos/${REPO}`, mock: 'E14:error-500', milestone: 'F6' },
  {
    name: 'graph-list-large',
    path: `/predictions/${PRED}?tab=graph&view=list`,
    mock: 'E10:high,E11:large',
    milestone: 'F6',
  },
  { name: 'not-found', path: '/definitely/not/here' },
  { name: 'repo-404', path: `/repos/${REPO}`, mock: 'E06:error-404' },
  { name: 'repo-403', path: `/repos/${REPO}`, mock: 'E06:error-403' },
  { name: 'repo-500', path: `/repos/${REPO}`, mock: 'E07:error-500' },
];
