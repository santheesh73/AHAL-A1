import type { Page } from '@playwright/test';

import { PRED, REPO } from './support';

/** Every F0 route (spec §4), with the mock states that show its main variants. */
export interface RouteState {
  name: string;
  path: string;
  mock?: string;
  /** Milestone whose screens this state belongs to (screenshots go to e2e/screenshots/<milestone>/). */
  milestone?: 'F1';
  /** Extra steps after the page settles (for example opening a toggle). */
  after?: (page: Page) => Promise<void>;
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
      await page.getByRole('button', { name: 'View as table' }).click();
      await page.getByRole('table', { name: 'Predictions per week by risk band' }).waitFor();
    },
  },
  { name: 'overview-backfilling', path: `/repos/${REPO}`, mock: 'E07:backfilling', milestone: 'F1' },
  { name: 'overview-no-data', path: `/repos/${REPO}`, mock: 'E07:no-data', milestone: 'F1' },
  { name: 'prs', path: `/repos/${REPO}/prs`, mock: 'E08:mixed-status' },
  { name: 'prs-empty', path: `/repos/${REPO}/prs`, mock: 'E08:empty' },
  { name: 'pr', path: `/repos/${REPO}/prs/482` },
  { name: 'prediction', path: `/predictions/${PRED}` },
  { name: 'prediction-unresolved', path: `/predictions/${PRED}?tab=unresolved`, mock: 'E10:partial' },
  { name: 'prediction-graph', path: `/predictions/${PRED}?tab=graph` },
  { name: 'accuracy', path: `/repos/${REPO}/accuracy` },
  { name: 'accuracy-no-backtest', path: `/repos/${REPO}/accuracy`, mock: 'E14:no-backtest' },
  { name: 'settings', path: `/repos/${REPO}/settings` },
  { name: 'not-found', path: '/definitely/not/here' },
  { name: 'repo-404', path: `/repos/${REPO}`, mock: 'E06:error-404' },
  { name: 'repo-403', path: `/repos/${REPO}`, mock: 'E06:error-403' },
  { name: 'repo-500', path: `/repos/${REPO}`, mock: 'E07:error-500' },
];
