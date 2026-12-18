// k6 webhook load (B9, NFR-01). Run by `pnpm --filter @ahal/worker load` (apps/worker/test/load/run.ts), which starts
// the real API and workers on a synthetic repository and passes:
//   API_URL, WEBHOOK_SECRET, PLAN=/load-data/plan.json ({ repo, base, prs: [{ number, heads: [sha…] }] }),
//   BASE_PER_MIN (20,000/day ≈ 14 per minute), BURST_FACTOR (10), PHASE (duration of each phase, e.g. "5m").
// Shape: base rate, a burst at BURST_FACTOR × base, base, a second burst, base. Each iteration pushes the next head of
// one PR (pull_request.synchronize); 10 % are followed at once by a superseding push of the same PR, and 5 % of
// deliveries are re-sent with the same delivery ID (GitHub redelivers; the API must dedupe). Every request is tagged
// with its head SHA so the driver can join ACK times (k6 JSON output) to the fake GitHub's check completion times.
/* global open, __ENV */ // k6 runtime globals
import { check } from 'k6';
import crypto from 'k6/crypto';
import exec from 'k6/execution';
import http from 'k6/http';

const plan = JSON.parse(open(__ENV.PLAN));
const API = __ENV.API_URL;
const SECRET = __ENV.WEBHOOK_SECRET;
const BASE = Number(__ENV.BASE_PER_MIN || 14);
const BURST = BASE * Number(__ENV.BURST_FACTOR || 10);
const PHASE = __ENV.PHASE || '5m';

export const options = {
  discardResponseBodies: true,
  scenarios: {
    webhooks: {
      executor: 'ramping-arrival-rate',
      startRate: BASE,
      timeUnit: '1m',
      preAllocatedVUs: 20,
      maxVUs: 100,
      stages: [
        { target: BASE, duration: PHASE },
        { target: BURST, duration: '10s' },
        { target: BURST, duration: PHASE },
        { target: BASE, duration: '10s' },
        { target: BASE, duration: PHASE },
        { target: BURST, duration: '10s' },
        { target: BURST, duration: PHASE },
        { target: BASE, duration: '10s' },
        { target: BASE, duration: PHASE },
      ],
    },
  },
  thresholds: {
    // NFR-06 (inferred): webhook ACK p95 ≤ 1 s and no 5xx.
    'http_req_duration{kind:webhook}': ['p(95)<1000'],
    'checks{check:no_5xx}': ['rate==1'],
  },
  summaryTrendStats: ['avg', 'med', 'p(90)', 'p(95)', 'p(99)', 'max'],
};

const T0 = Date.UTC(2026, 11, 1, 10, 0, 0);
const repository = {
  id: plan.repo.githubRepoId,
  full_name: plan.repo.fullName,
  default_branch: 'main',
  private: true,
};

function push(pr, headIndex, seq, deliveryId, duplicate) {
  const head = pr.heads[headIndex % pr.heads.length];
  const body = JSON.stringify({
    action: 'synchronize',
    number: pr.number,
    pull_request: {
      number: pr.number,
      state: 'open',
      draft: false,
      // Seconds precision, strictly increasing per delivery: a later push is newer (supersede order, FR-02).
      updated_at: new Date(T0 + seq * 1000).toISOString().replace('.000Z', 'Z'),
      merged: false,
      merged_at: null,
      merge_commit_sha: null,
      head: { ref: `load-${pr.number}`, sha: head, repo: repository },
      base: { ref: 'main', sha: plan.base, repo: repository },
    },
    repository,
    installation: { id: plan.installationId },
    sender: { login: 'load-dev' },
  });
  const send = () =>
    http.post(`${API}/webhooks/github`, body, {
      headers: {
        'content-type': 'application/json',
        'x-github-event': 'pull_request',
        'x-github-delivery': deliveryId,
        'x-hub-signature-256': `sha256=${crypto.hmac('sha256', SECRET, body, 'hex')}`,
      },
      tags: { kind: 'webhook', head, duplicate: duplicate ? 'yes' : 'no' },
    });
  const res = send();
  check(res, {
    no_5xx: (r) => r.status < 500,
    accepted: (r) => r.status === 202 || r.status === 200,
  });
  if (duplicate) {
    const again = send();
    check(again, { no_5xx: (r) => r.status < 500, dedupe: (r) => r.status === 200 });
  }
}

export default function () {
  const i = exec.scenario.iterationInTest;
  const prs = plan.prs;
  const pr = prs[i % prs.length];
  const headIndex = Math.floor(i / prs.length) * 2; // even heads; the odd one after it is the superseding push
  // Deterministic per iteration (same run → same mix): 10 % superseded, 5 % duplicated.
  const supersede = i % 10 === 3;
  const duplicate = i % 20 === 7;
  push(pr, headIndex, i * 2, `load-${i}-a`, duplicate);
  if (supersede) push(pr, headIndex + 1, i * 2 + 1, `load-${i}-b`, false);
}

export function handleSummary(data) {
  return { '/out/webhooks-summary.json': JSON.stringify(data, null, 2) };
}
