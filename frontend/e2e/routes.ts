import { PRED, REPO } from './support';

/** Every F0 route (spec §4), with the mock states that show its main variants. */
export const ROUTES: { name: string; path: string; mock?: string }[] = [
  { name: 'login', path: '/login', mock: 'E04:error-401' },
  { name: 'login-error', path: '/login?error=access_denied', mock: 'E04:error-401' },
  { name: 'repos', path: '/repos' },
  { name: 'repos-backfilling', path: '/repos', mock: 'E05:backfilling' },
  { name: 'repos-empty', path: '/repos', mock: 'E05:empty' },
  { name: 'overview', path: `/repos/${REPO}` },
  { name: 'overview-no-data', path: `/repos/${REPO}`, mock: 'E07:no-data' },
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
