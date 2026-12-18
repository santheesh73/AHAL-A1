// k6 dashboard API load (B9, NFR-06 — inferred: p95 ≤ 500 ms, errors < 1 %). Run by
// `pnpm --filter @ahal/api load:dashboard` (apps/api/test/load/dashboard.ts), which serves the seeded mock world with
// the real handlers, Postgres and the Redis permission cache, logs in one session per VU, and passes:
//   API_URL, SESSIONS=/load-data/sessions.json ([cookie…]), VUS (50), DURATION ("5m").
// Each VU walks the dashboard's read endpoints in order, one request per second (a busy user clicking through).
/* global open, __ENV */ // k6 runtime globals
import { check, sleep } from 'k6';
import exec from 'k6/execution';
import http from 'k6/http';

const sessions = JSON.parse(open(__ENV.SESSIONS));
const API = __ENV.API_URL;
const R = 'repo_01JD8Y6Q3W';
const P = 'pred_01JDA1P9Q8';
const ENDPOINTS = [
  ['E04', '/api/v1/me'],
  ['E05', '/api/v1/repos'],
  ['E06', `/api/v1/repos/${R}`],
  ['E07', `/api/v1/repos/${R}/overview`],
  ['E08', `/api/v1/repos/${R}/prs`],
  ['E09', `/api/v1/repos/${R}/prs/482`],
  ['E10', `/api/v1/predictions/${P}`],
  ['E11', `/api/v1/predictions/${P}/graph`],
  ['E14', `/api/v1/repos/${R}/accuracy`],
  ['E15', `/api/v1/repos/${R}/settings`],
];

const thresholds = {
  'http_req_duration{kind:api}': ['p(95)<500'],
  'http_req_failed{kind:api}': ['rate<0.01'],
};
for (const [name] of ENDPOINTS) thresholds[`http_req_duration{endpoint:${name}}`] = ['p(95)<500'];

export const options = {
  discardResponseBodies: true,
  scenarios: {
    dashboard: {
      executor: 'constant-vus',
      vus: Number(__ENV.VUS || 50),
      duration: __ENV.DURATION || '5m',
    },
  },
  thresholds,
  summaryTrendStats: ['avg', 'med', 'p(90)', 'p(95)', 'p(99)', 'max'],
};

export default function () {
  const cookie = sessions[(exec.vu.idInTest - 1) % sessions.length];
  const [name, path] = ENDPOINTS[exec.vu.iterationInScenario % ENDPOINTS.length];
  const res = http.get(`${API}${path}`, {
    headers: { cookie },
    tags: { kind: 'api', endpoint: name },
  });
  check(res, { '2xx': (r) => r.status >= 200 && r.status < 300 });
  sleep(1);
}

export function handleSummary(data) {
  return { '/out/dashboard-summary.json': JSON.stringify(data, null, 2) };
}
