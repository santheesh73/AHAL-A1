// `pnpm --filter @ahal/worker e2e -- --clone <full clone> [--pushes 20] [--no-scip] [--out <dir>]`
// The measured local end-to-end run (B6 acceptance 1): a real repository served from a local bare copy, the real API
// and workers, a fake GitHub. The PR's base is the pin minus N first-parent commits; push i moves the PR head to the
// pin minus (N - i), so the PR grows by one real merged change per push. Each push is a signed
// `pull_request.synchronize`; latency = webhook sent → its check run completed (fake GitHub's clock). Pushes are
// sequential (each waits for its check). Writes `<out>/e2e.json` and `<out>/e2e.md`.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

import { pullRequestIdOf } from '@ahal/contracts';
import { withTenant } from '@ahal/db';

import { git, pullRequestPayload, startHarness, updatedAt, type HarnessRepo } from './harness.js';

const { values } = parseArgs({
  options: {
    clone: { type: 'string' },
    pin: { type: 'string' },
    name: { type: 'string', default: 'trpc/trpc' },
    pushes: { type: 'string', default: '20' },
    'no-scip': { type: 'boolean', default: false },
    out: { type: 'string', default: 'evaluation/reports/b6-e2e' },
  },
});
if (!values.clone) {
  process.stderr.write('usage: e2e --clone <full clone> [--pin <sha>] [--pushes 20] [--no-scip]\n');
  process.exit(2);
}

const PR = 1;
const pushes = Number(values.pushes);
const clone = resolve(values.clone);
const pin = git(clone, 'rev-parse', `${values.pin ?? 'HEAD'}^{commit}`);
const line = git(clone, 'rev-list', '--first-parent', `--max-count=${pushes + 1}`, pin)
  .split('\n')
  .reverse();
const [base, ...heads] = line;
if (!base || heads.length !== pushes) throw new Error('not enough first-parent history');

const root = mkdtempSync(join(tmpdir(), 'ahal-e2e-run-'));
const upstream = join(root, 'upstream.git');
git(root, 'clone', '--quiet', '--bare', clone, upstream);
git(upstream, 'update-ref', 'refs/heads/main', base);
git(upstream, 'symbolic-ref', 'HEAD', 'refs/heads/main');

const repo: HarnessRepo = {
  upstream,
  fullName: values.name,
  githubRepoId: 9_000_001,
  defaultBranch: 'main',
};
const log = (s: string) => process.stderr.write(`${s}\n`);

const h = await startHarness({ repo, scip: !values['no-scip'], concurrency: 2 });
try {
  let t = Date.now();
  await h.installAndBackfill(30 * 60_000);
  const backfillMs = Date.now() - t;
  log(`installed and backfilled in ${(backfillMs / 1000).toFixed(1)} s`);

  const rows: {
    push: number;
    head: string;
    filesChanged: number;
    latencyMs: number;
    score: number | null;
    conclusion: string | null;
    serverMs: Record<string, number> | null;
  }[] = [];
  for (const [i, head] of heads.entries()) {
    git(upstream, 'update-ref', `refs/pull/${PR}/head`, head);
    t = Date.now();
    const status = await h.deliver(
      'pull_request',
      pullRequestPayload(repo, {
        action: i === 0 ? 'opened' : 'synchronize',
        number: PR,
        headSha: head,
        baseSha: base,
        updatedAt: updatedAt(i),
      }),
    );
    if (status !== 202) throw new Error(`push ${i + 1}: webhook answered ${status}`);
    const check = await h.gh.waitForCompletedCheck(head, 10 * 60_000);
    const latencyMs = check.completedAt! - t;
    const analysis = await withTenant(h.db, h.tenant, (tx) =>
      tx.query<{ timings: Record<string, number> | null; score: number | null }>(
        `SELECT a.timings, p.score FROM analyses a LEFT JOIN predictions p ON p.id = a.prediction_id
         WHERE a.pr_id = $1 AND a.head_sha = $2`,
        [pullRequestIdOf(repo.githubRepoId, PR), head],
      ),
    );
    const filesChanged = git(clone, 'diff', '--name-only', base, head)
      .split('\n')
      .filter(Boolean).length;
    rows.push({
      push: i + 1,
      head: head.slice(0, 12),
      filesChanged,
      latencyMs,
      score: analysis.rows[0]?.score ?? null,
      conclusion: check.conclusion,
      serverMs: analysis.rows[0]?.timings ?? null,
    });
    log(
      `push ${i + 1}/${pushes}: ${(latencyMs / 1000).toFixed(1)} s, ${filesChanged} files, score ${analysis.rows[0]?.score ?? '—'}`,
    );
  }
  await h.drain('analyze-pr', 60_000);

  const sorted = rows.map((r) => r.latencyMs).sort((a, b) => a - b);
  const q = (p: number) => sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)]!;
  const commentPosts = h.gh.calls.filter(
    (c) => c.method === 'POST' && c.path.endsWith(`/issues/${PR}/comments`),
  ).length;
  const comment = h.gh.comments.find((c) => c.prNumber === PR);
  const summary = {
    repo: values.name,
    pin,
    base,
    pushes,
    scip: !values['no-scip'],
    backfillMs,
    latencyMs: { p50: q(0.5), p95: q(0.95), max: sorted.at(-1)!, min: sorted[0]! },
    targetP95Ms: 90_000,
    comment: {
      posts: commentPosts,
      edits: comment ? comment.history.length - 1 : 0,
      threshold: 30,
      pushesAtOrAboveThreshold: rows.filter((r) => (r.score ?? 0) >= 30).length,
    },
    checks: {
      completed: h.gh.checkRuns.filter((c) => c.status === 'completed').length,
      inProgress: h.gh.checkRuns.filter((c) => c.status !== 'completed').length,
    },
    rows,
  };
  const out = resolve(values.out);
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, 'e2e.json'), `${JSON.stringify(summary, null, 2)}\n`);
  const s = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
  writeFileSync(
    join(out, 'e2e.md'),
    [
      `# B6 local end-to-end run: ${values.name}`,
      '',
      'Generated by `pnpm --filter @ahal/worker e2e`. It runs the real API and workers against Postgres 16, Redis 7 and git. The GitHub REST API is a local fake, and the repository is served from a local bare copy (no github.com).',
      '',
      `- Pin \`${pin.slice(0, 12)}\`, PR base \`${base.slice(0, 12)}\`, ${pushes} sequential pushes (one merged change each), SCIP ${summary.scip ? 'on' : 'off'}.`,
      `- Install + history backfill: ${s(backfillMs)}.`,
      `- **Webhook → check completed: p50 ${s(summary.latencyMs.p50)}, p95 ${s(summary.latencyMs.p95)}, max ${s(summary.latencyMs.max)}** (target p95 ≤ 90 s).`,
      `- Comment: ${commentPosts} created, ${summary.comment.edits} in-place edits; ${summary.comment.pushesAtOrAboveThreshold} of ${pushes} pushes scored at or above the threshold (30).`,
      '',
      '| Push | Head | Files changed | Latency | Score | Check |',
      '| ---: | --- | ---: | ---: | ---: | --- |',
      ...rows.map(
        (r) =>
          `| ${r.push} | \`${r.head}\` | ${r.filesChanged} | ${s(r.latencyMs)} | ${r.score ?? '—'} | ${r.conclusion} |`,
      ),
      '',
    ].join('\n'),
  );
  log(
    `p50 ${s(summary.latencyMs.p50)} · p95 ${s(summary.latencyMs.p95)} · max ${s(summary.latencyMs.max)} → ${out}`,
  );
} finally {
  await h.close();
  rmSync(root, { recursive: true, force: true });
}
