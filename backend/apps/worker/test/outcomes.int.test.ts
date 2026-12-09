// B8 outcome tracker end to end, locally: real API (S01 over HTTP), real workers, Postgres 16, Redis 7 and git; a fake
// GitHub that serves Actions runs, jobs and JUnit artifact zips; webhook payloads constructed from GitHub's documented
// schemas (no network to record real ones). The scenario:
//   1. PR #7 is analysed; CI on its head fails, is re-run and passes (attempt 2 replaces 1); a Lint run fails.
//   2. PR #7 is squash-merged as M; pushes bring a fix of M's line (hotfix + SZZ), a revert of M and ten more commits.
//   3. Post-merge CI: M passes (with a JUnit report), the revert's run fails (position 2), a run at position 11 fails
//      (outside the ten-commit window).
//   4. The clock passes closes_at + 72 h: the sweep reports the window overdue (alert), mines the missing history,
//      closes the window and then reports complete.
//   5. A later PR's estMinutesSaved comes from test durations recorded before its base commit (hard rule 5).
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { pino } from 'pino';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { pullRequestIdOf } from '@ahal/contracts';
import {
  outcomesOf,
  outcomeWindowOf,
  withTenant,
  type OutcomeRecord,
  type TenantTx,
} from '@ahal/db';
import { exportOutcomes, OutcomeExportLineSchema } from '@ahal/outcomes';
import { makeZip } from '@ahal/outcomes/testing';

import { outcomeSweepOnce, OUTCOME_SWEEP_LOCK } from '../src/outcomes/sweep.js';
import {
  git,
  pullRequestPayload,
  pushPayload,
  startHarness,
  updatedAt,
  workflowRunPayload,
  type Harness,
  type HarnessRepo,
} from './e2e/harness.js';

const PR = 7;
const DOCS_PR = 8;
const WAIT = 60_000;
const DAY = 86_400;
const T0 = 1_764_000_000;
const MERGED_AT = T0 + DAY;

const iso = (s: number) => new Date(s * 1000).toISOString();

/** Commits with author and committer dates both `at` (history times are what the window rules read). */
function execCommit(cwd: string, message: string, at: number) {
  const date = `${at} +0000`;
  execFileSync('git', ['-c', 'commit.gpgsign=false', 'commit', '--quiet', '-m', message], {
    cwd,
    env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

/** Main up to B, PR #7's head H, and (on main after B) M, F, R and ten later commits; a docs PR off the last one. */
function makeRepo(root: string) {
  const work = join(root, 'work');
  mkdirSync(join(work, 'src'), { recursive: true });
  mkdirSync(join(work, 'test'), { recursive: true });
  const run = (...args: string[]) => git(work, ...args);
  run('init', '--quiet', '--initial-branch=main');
  run('config', 'user.email', 'e2e@example.test');
  run('config', 'user.name', 'E2E');
  const write = (file: string, text: string) => writeFileSync(join(work, file), text);
  const commit = (message: string, at: number) => {
    run('add', '-A');
    execCommit(work, message, at);
    return run('rev-parse', 'HEAD');
  };
  const add = 'export function add(a: number, b: number) {\n  return a + b;\n}\n';
  write('package.json', JSON.stringify({ name: 'widgets', scripts: { test: 'vitest run' } }));
  write('tsconfig.json', JSON.stringify({ compilerOptions: { strict: true } }));
  write('src/core.ts', add);
  write(
    'src/api.ts',
    "import { add } from './core';\nexport const total = (xs: number[]) => xs.reduce(add, 0);\n",
  );
  write('test/core.test.ts', "import { add } from '../src/core';\nexport const t = add(1, 2);\n");
  write('README.md', '# widgets\n');
  let t = T0;
  commit('initial commit', t);
  for (let i = 0; i < 4; i++) {
    write(
      'src/api.ts',
      `import { add } from './core';\nexport const total = (xs: number[]) => xs.reduce(add, ${i} - ${i});\n`,
    );
    commit(`chore: tidy api (#${100 + i})`, (t += 3600));
  }
  const base = run('rev-parse', 'HEAD');
  const mul = `${add}export function mul(a: number, b: number) {\n  return a * b;\n}\n`;

  run('checkout', '--quiet', '-b', 'feature');
  write('src/core.ts', mul);
  const head = commit('feat: add mul', t + 600);

  // The squash merge and what follows on main.
  run('checkout', '--quiet', 'main');
  write('src/core.ts', mul);
  const merge = commit(`feat: add mul (#${PR})`, MERGED_AT);
  write('src/core.ts', mul.replace('return a * b;', 'return b === 0 ? 0 : a * b;'));
  const fix = commit('fix: mul by zero', MERGED_AT + DAY);
  write('src/core.ts', add);
  const revert = commit(
    `Revert "feat: add mul (#${PR})"\n\nThis reverts commit ${merge}.`,
    MERGED_AT + 2 * DAY,
  );
  const later: string[] = [];
  for (let i = 3; i <= 12; i++) {
    write('README.md', `# widgets\n\nnote ${i}\n`);
    later.push(commit(`docs: note ${i}`, MERGED_AT + i * DAY));
  }
  const last = later.at(-1)!;
  run('checkout', '--quiet', '-b', 'docs');
  write('README.md', '# widgets\n\nUsage notes.\n');
  const docsHead = commit('docs: usage', MERGED_AT + 13 * DAY);
  run('checkout', '--quiet', 'main');

  const upstream = join(root, 'upstream.git');
  git(root, 'clone', '--quiet', '--bare', work, upstream);
  // GitHub starts with main at the base; pushes move it.
  git(upstream, 'update-ref', 'refs/heads/main', base);
  git(upstream, 'update-ref', `refs/pull/${PR}/head`, head);
  return { upstream, base, head, merge, fix, revert, later, last, docsHead };
}

const JUNIT = `<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="vitest tests" tests="3" failures="0" time="91.5">
  <testsuite name="test/core.test.ts" tests="3" time="91.5">
    <testcase classname="test/core.test.ts" name="adds" time="45.5" file="/home/runner/work/widgets/widgets/test/core.test.ts"/>
    <testcase classname="test/core.test.ts" name="adds zero" time="45.5" file="/home/runner/work/widgets/widgets/test/core.test.ts"/>
    <testcase classname="test/core.test.ts" name="later" time="0.5" file="/home/runner/work/widgets/widgets/test/core.test.ts"><skipped/></testcase>
  </testsuite>
</testsuites>
`;

describe('outcome tracker end to end (local)', () => {
  let root: string;
  let h: Harness;
  let repo: HarnessRepo;
  let r: ReturnType<typeof makeRepo>;
  let clock = (MERGED_AT + 3600) * 1000;
  let predictionId: string;
  const logs: { level: number; alert?: string; msg: string }[] = [];
  const sweepLogger = pino(
    { level: 'info' },
    { write: (line: string) => void logs.push(JSON.parse(line) as (typeof logs)[number]) },
  );

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), 'ahal-outcomes-repo-'));
    r = makeRepo(root);
    repo = {
      upstream: r.upstream,
      fullName: 'acme/widgets',
      githubRepoId: 5_550_002,
      defaultBranch: 'main',
    };
    h = await startHarness({ repo, scip: false, outcomesNow: () => clock });
    await h.installAndBackfill(WAIT);
  }, 180_000);

  afterAll(async () => {
    await h?.close();
    rmSync(root, { recursive: true, force: true });
  });

  /** Registers a completed run in the fake Actions API and delivers its workflow_run webhook. */
  const ciRun = async (run: {
    id: number;
    name: string;
    headSha: string;
    branch: string;
    event: string;
    attempt: number;
    conclusion: 'success' | 'failure';
    completedAt: number;
    jobs: { name: string; conclusion: 'success' | 'failure' }[];
    junit?: string;
    /** PRs GitHub lists for the run (default: #7 for PR events). */
    prs?: number[];
  }) => {
    h.gh.actions.runs.set(run.id, {
      id: run.id,
      name: run.name,
      head_sha: run.headSha,
      head_branch: run.branch,
      event: run.event,
      run_attempt: run.attempt,
      status: 'completed',
      conclusion: run.conclusion,
      run_started_at: iso(run.completedAt - 120),
      updated_at: iso(run.completedAt),
      pull_requests: (run.prs ?? (run.event === 'pull_request' ? [PR] : [])).map((number) => ({
        number,
      })),
    });
    h.gh.actions.jobs.set(
      `${run.id}.${run.attempt}`,
      run.jobs.map((j, i) => ({
        id: run.id * 100 + i,
        name: j.name,
        conclusion: j.conclusion,
        started_at: iso(run.completedAt - 110),
        completed_at: iso(run.completedAt - 5),
      })),
    );
    if (run.junit) {
      const zip = makeZip([{ name: 'junit.xml', data: run.junit }]);
      const artifactId = run.id * 10;
      h.gh.actions.artifacts.set(run.id, [
        { id: artifactId, name: 'junit-report', size_in_bytes: zip.length, expired: false },
        { id: artifactId + 1, name: 'dist', size_in_bytes: 1_000_000, expired: false },
      ]);
      h.gh.actions.blobs.set(artifactId, zip);
    }
    expect(
      await h.deliver(
        'workflow_run',
        workflowRunPayload(repo, {
          id: run.id,
          name: run.name,
          headSha: run.headSha,
          attempt: run.attempt,
          conclusion: run.conclusion,
        }),
      ),
    ).toBe(202);
    await h.drain('ingest-ci', WAIT);
  };

  const push = async (before: string, after: string) => {
    git(r.upstream, 'update-ref', 'refs/heads/main', after);
    expect(await h.deliver('push', pushPayload(repo, { before, after }))).toBe(202);
    await h.drain('mine-history', WAIT);
  };

  const sweep = async () => {
    await h.redis.del(OUTCOME_SWEEP_LOCK);
    const result = await outcomeSweepOnce({
      db: h.db,
      redis: h.redis,
      logger: sweepLogger,
      enqueue: h.githubApp.enqueueTrackOutcomes,
      metrics: h.githubApp.outcomeMetrics,
      now: () => clock,
    });
    await h.drain('track-outcomes', WAIT);
    return result!;
  };

  const tx = <T>(fn: (t: TenantTx) => Promise<T>) => withTenant(h.db, h.tenant, fn);

  it('analyses PR #7 and stores its head CI: a re-run replaces the failed attempt', async () => {
    expect(
      await h.deliver(
        'pull_request',
        pullRequestPayload(repo, {
          action: 'opened',
          number: PR,
          headSha: r.head,
          baseSha: r.base,
          updatedAt: updatedAt(0),
        }),
      ),
    ).toBe(202);
    await h.gh.waitForCompletedCheck(r.head, WAIT);
    const prId = pullRequestIdOf(repo.githubRepoId, PR);
    const { rows } = await tx((t) =>
      t.query<{ id: string; report: { tests: { estMinutesSaved: number | null } } }>(
        'SELECT id, report FROM predictions WHERE pr_id = $1',
        [prId],
      ),
    );
    expect(rows).toHaveLength(1);
    predictionId = rows[0]!.id;
    // No CI ran before PR #7's base: no durations, no estimate.
    expect(rows[0]!.report.tests.estMinutesSaved).toBeNull();

    const pr = { headSha: r.head, branch: 'feature', event: 'pull_request' } as const;
    const at = MERGED_AT - 3 * 3600;
    await ciRun({
      ...pr,
      id: 501,
      name: 'CI',
      attempt: 1,
      conclusion: 'failure',
      completedAt: at,
      jobs: [{ name: 'test', conclusion: 'failure' }],
    });
    await ciRun({
      ...pr,
      id: 501,
      name: 'CI',
      attempt: 2,
      conclusion: 'success',
      completedAt: at + 600,
      jobs: [{ name: 'test', conclusion: 'success' }],
    });
    await ciRun({
      ...pr,
      id: 502,
      name: 'Lint',
      attempt: 1,
      conclusion: 'failure',
      completedAt: at,
      jobs: [
        { name: 'eslint', conclusion: 'failure' },
        { name: 'format', conclusion: 'success' },
      ],
    });
    // A run on an unrelated branch head is acknowledged and dropped.
    await ciRun({
      id: 503,
      name: 'CI',
      headSha: 'e'.repeat(40),
      branch: 'other',
      event: 'pull_request',
      attempt: 1,
      conclusion: 'failure',
      completedAt: at,
      jobs: [],
      prs: [],
    });
    // A run GitHub lists for PR #7 on a head AHAL has not analysed yet (a fast workflow beating analyze-pr): kept.
    await ciRun({
      id: 504,
      name: 'Lint',
      headSha: 'f'.repeat(40),
      branch: 'feature',
      event: 'pull_request',
      attempt: 1,
      conclusion: 'success',
      completedAt: at,
      jobs: [],
    });

    const runs = await tx((t) =>
      t.query<{ id: string; attempt: number; conclusion: string }>(
        'SELECT id::text, attempt, conclusion FROM ci_runs ORDER BY id',
      ),
    );
    expect(runs.rows).toEqual([
      { id: '501', attempt: 2, conclusion: 'success' },
      { id: '502', attempt: 1, conclusion: 'failure' },
      { id: '504', attempt: 1, conclusion: 'success' },
    ]);
  }, 120_000);

  it('opens the 14-day window on merge', async () => {
    await push(r.base, r.merge);
    expect(
      await h.deliver(
        'pull_request',
        pullRequestPayload(repo, {
          action: 'closed',
          number: PR,
          headSha: r.head,
          baseSha: r.base,
          updatedAt: updatedAt(10),
          merged: { sha: r.merge, at: iso(MERGED_AT).replace('.000Z', 'Z') },
        }),
      ),
    ).toBe(202);
    await h.drain('github-sync', WAIT);
    await h.drain('track-outcomes', WAIT);
    const w = await tx((t) => outcomeWindowOf(t, predictionId));
    expect(w).toMatchObject({
      mergeSha: r.merge,
      mergedAt: iso(MERGED_AT),
      closesAt: iso(MERGED_AT + 14 * DAY),
      closedAt: null,
      headMatches: true,
      pendingReason: null,
    });
    // Only the PR-head Lint failure so far.
    expect((await tx((t) => outcomesOf(t, predictionId))).map((o) => o.ref)).toEqual(['502']);
  }, 120_000);

  it('links post-merge CI, the hotfix, the SZZ fix and the revert; closes only on complete history', async () => {
    // Pushed and mined: M → F → R. The ten later commits reach GitHub without a push AHAL sees.
    await push(r.merge, r.revert);
    git(r.upstream, 'update-ref', 'refs/heads/main', r.last);
    h.gh.branches.set('main', r.last);

    const main = { branch: 'main', event: 'push' } as const;
    await ciRun({
      ...main,
      id: 601,
      name: 'CI',
      headSha: r.merge,
      attempt: 1,
      conclusion: 'success',
      completedAt: MERGED_AT + 3600,
      jobs: [{ name: 'test', conclusion: 'success' }],
      junit: JUNIT,
    });
    await ciRun({
      ...main,
      id: 602,
      name: 'CI',
      headSha: r.revert,
      attempt: 1,
      conclusion: 'failure',
      completedAt: MERGED_AT + 2 * DAY + 3600,
      jobs: [{ name: 'test', conclusion: 'failure' }],
    });
    // Position 11 (r.later[8]): outside the merge commit + 10 commits.
    await ciRun({
      ...main,
      id: 603,
      name: 'CI',
      headSha: r.later[8]!,
      attempt: 1,
      conclusion: 'failure',
      completedAt: MERGED_AT + 11 * DAY + 3600,
      jobs: [{ name: 'test', conclusion: 'failure' }],
    });

    // The artifact zip was fetched from storage without the installation token; the build artifact was not fetched.
    const blobCalls = h.gh.calls.filter((c) => c.path.startsWith('/_blob/'));
    expect(blobCalls.map((c) => [c.path, c.body])).toEqual([
      ['/_blob/6010', { authorization: null }],
    ]);
    const tests = await tx((t) =>
      t.query<{ file: string; status: string; duration_ms: number }>(
        'SELECT file, status, duration_ms::int AS duration_ms FROM ci_tests WHERE run_id = 601 ORDER BY ord',
      ),
    );
    expect(tests.rows).toEqual([
      { file: 'test/core.test.ts', status: 'passed', duration_ms: 45_500 },
      { file: 'test/core.test.ts', status: 'passed', duration_ms: 45_500 },
      { file: 'test/core.test.ts', status: 'skipped', duration_ms: 500 },
    ]);

    // Past closes_at + 72 h (the overdue grace). The first sweep sees the window overdue (before its jobs run) and alerts.
    clock = (MERGED_AT + 17 * DAY + 3600) * 1000;
    const first = await sweep();
    expect(first.enqueued).toBe(1);
    expect(first.overdue).toEqual([
      { tenant: h.tenant, predictionId, closesAt: iso(MERGED_AT + 14 * DAY), pendingReason: null },
    ]);
    expect(logs.filter((l) => l.alert === 'outcome_completeness')).toHaveLength(1);
    expect(logs.find((l) => l.alert)!.level).toBe(50);
    expect((await h.githubApp.outcomeMetrics.windowsOverdue.get()).values[0]!.value).toBe(1);
    // Its track-outcomes job found history behind GitHub's head: not closed, mining enqueued up to the head.
    expect(await tx((t) => outcomeWindowOf(t, predictionId))).toMatchObject({
      closedAt: null,
      pendingReason: 'history_behind',
    });
    await h.drain('mine-history', WAIT);

    clock += 3600_000;
    const second = await sweep();
    expect(second.overdue.map((o) => o.pendingReason)).toEqual(['history_behind']);
    const closed = await tx((t) => outcomeWindowOf(t, predictionId));
    expect(closed).toMatchObject({ closedAt: new Date(clock).toISOString(), pendingReason: null });
    expect((await h.githubApp.outcomeMetrics.windowsClosed.get()).values[0]!.value).toBe(1);

    const outcomes = await tx((t) => outcomesOf(t, predictionId));
    const view = (o: OutcomeRecord) => [o.type, o.phase, o.ref, o.files, o.observedAt, o.detail];
    expect(outcomes.map(view)).toEqual([
      [
        'ci_fail',
        'post_merge',
        '602',
        [],
        iso(MERGED_AT + 2 * DAY + 3600),
        {
          workflow: 'CI',
          attempt: 1,
          conclusion: 'failure',
          failedJobs: ['test'],
          sha: r.revert,
          position: 2,
        },
      ],
      [
        'ci_fail',
        'pr_head',
        '502',
        [],
        iso(MERGED_AT - 3 * 3600),
        {
          workflow: 'Lint',
          attempt: 1,
          conclusion: 'failure',
          failedJobs: ['eslint'],
          sha: r.head,
        },
      ],
      [
        'hotfix',
        'post_merge',
        r.fix,
        ['src/core.ts'],
        iso(MERGED_AT + DAY),
        { confidence: 'low', inducing: [r.merge] },
      ],
      [
        'revert',
        'post_merge',
        r.revert,
        ['src/core.ts'],
        iso(MERGED_AT + 2 * DAY),
        { confidence: 'high', inducing: [r.merge] },
      ],
      [
        'szz',
        'post_merge',
        r.fix,
        ['src/core.ts'],
        iso(MERGED_AT + DAY),
        { confidence: 'low', inducing: [r.merge] },
      ],
    ]);

    // Complete: nothing overdue, no alert, and a closed window is final (a re-run changes nothing).
    clock += 3600_000;
    const third = await sweep();
    expect(third).toMatchObject({
      enqueued: 0,
      due: 1,
      closed: 1,
      overdue: [],
      mergedWithoutWindow: [],
    });
    expect(logs.filter((l) => l.alert === 'outcome_completeness')).toHaveLength(2);
    expect((await h.githubApp.outcomeMetrics.windowsOverdue.get()).values[0]!.value).toBe(0);
    await h.githubApp.enqueueTrackOutcomes({
      repoId: h.repoId,
      installationId: 77,
      predictionId,
      key: 'again',
    });
    await h.drain('track-outcomes', WAIT);
    expect(await tx((t) => outcomesOf(t, predictionId))).toEqual(outcomes);
  }, 240_000);

  it('exports the closed window deterministically', async () => {
    const run = async () => {
      const lines: string[] = [];
      await exportOutcomes(h.db, { closedOnly: true, write: (l) => void lines.push(l) });
      return lines.join('');
    };
    const a = await run();
    expect(await run()).toBe(a);
    const lines = a
      .trimEnd()
      .split('\n')
      .map((l) => OutcomeExportLineSchema.parse(JSON.parse(l)));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({
      prNumber: PR,
      prediction: { id: predictionId, estMinutesSaved: null },
      window: { mergeSha: r.merge, closedAt: expect.any(String) as string },
    });
    expect(lines[0]!.outcomes.map((o) => o.type)).toEqual([
      'ci_fail',
      'ci_fail',
      'hotfix',
      'revert',
      'szz',
    ]);
  });

  it("a later PR's estMinutesSaved uses test durations from before its base", async () => {
    git(r.upstream, 'update-ref', `refs/pull/${DOCS_PR}/head`, r.docsHead);
    expect(
      await h.deliver(
        'pull_request',
        pullRequestPayload(repo, {
          action: 'opened',
          number: DOCS_PR,
          headSha: r.docsHead,
          baseSha: r.last,
          updatedAt: updatedAt(20),
        }),
      ),
    ).toBe(202);
    await h.gh.waitForCompletedCheck(r.docsHead, WAIT);
    const { rows } = await tx((t) =>
      t.query<{ report: { tests: { estMinutesSaved: number | null } } }>(
        'SELECT report FROM predictions WHERE pr_id = $1',
        [pullRequestIdOf(repo.githubRepoId, DOCS_PR)],
      ),
    );
    // A docs-only change selects no tests: the 91 s of non-skipped test/core.test.ts cases are saved.
    expect(rows.map((x) => x.report.tests.estMinutesSaved)).toEqual([1.5]);
  }, 120_000);
});
