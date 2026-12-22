// B6 end to end, locally: install → backfill → PR pushes → one check per head and one comment, edited in place.
// Real API, workers, Postgres, Redis and git; a fake GitHub REST API; a small generated repository (no SCIP, for speed).
// The measured 20-push run on a real repository is `pnpm --filter @ahal/worker e2e` (test/e2e/run.ts).
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { pullRequestIdOf } from '@ahal/contracts';
import { activeWeights, publishCalibration, pullRequestCommentUrl, withTenant } from '@ahal/db';
import { createLlmGate, estimateTokens } from '@ahal/llm';
import { createDeadLetterQueue, DeadLetterSchema } from '@ahal/queues';

import {
  checkRunPayload,
  git,
  pullRequestPayload,
  startHarness,
  updatedAt,
  type Harness,
  type HarnessRepo,
} from './e2e/harness.js';

const PR = 7;
const LOW_PR = 8;
const TIE_PR = 9;
const CLOSED_PR = 10;
const DEADLINE_PR = 11;
const BUDGET_PR = 12;
const COMPUTE_PR = 13;
const LLM_DOWN_PR = 14;
const LLM_OK_PR = 15;
const WEIGHTS_PR = 16;
const WAIT = 60_000;

/** A small TypeScript repository with history, and a PR branch of five pushes. */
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
  write('package.json', JSON.stringify({ name: 'widgets', scripts: { test: 'vitest run' } }));
  write('tsconfig.json', JSON.stringify({ compilerOptions: { strict: true } }));
  write('src/core.ts', 'export function add(a: number, b: number) {\n  return a + b;\n}\n');
  write(
    'src/api.ts',
    "import { add } from './core';\nexport const total = (xs: number[]) => xs.reduce(add, 0);\n",
  );
  write(
    'src/cli.ts',
    "import { total } from './api';\nexport function main() {\n  return total([1, 2]);\n}\n",
  );
  write('test/core.test.ts', "import { add } from '../src/core';\nexport const t = add(1, 2);\n");
  write('README.md', '# widgets\n');
  let t = 1_764_000_000;
  commit('initial commit', t);
  // History on main: the API and core change together.
  for (let i = 0; i < 12; i++) {
    write(
      'src/core.ts',
      `export function add(a: number, b: number) {\n  return a + b + ${i} - ${i};\n}\n`,
    );
    if (i % 2 === 0)
      write(
        'src/api.ts',
        `import { add } from './core';\nexport const total = (xs: number[]) => xs.reduce(add, ${i} - ${i});\n`,
      );
    commit(`fix: adjust add (#${100 + i})`, (t += 3600));
  }
  const base = run('rev-parse', 'HEAD');
  // PR branch: five pushes changing the core function.
  run('checkout', '--quiet', '-b', 'feature');
  const heads: string[] = [];
  for (let i = 0; i < 5; i++) {
    write(
      'src/core.ts',
      `export function add(a: number, b: number) {\n  return a + b + ${i * 0};\n}\nexport const version${i} = ${i};\n`,
    );
    heads.push(commit(`feat: push ${i}`, (t += 600)));
  }
  // A docs-only PR.
  run('checkout', '--quiet', '-b', 'docs', base);
  write('README.md', '# widgets\n\nUsage notes.\n');
  const docsHead = commit('docs: usage', t + 600);
  run('checkout', '--quiet', 'main');

  const upstream = join(root, 'upstream.git');
  git(root, 'clone', '--quiet', '--bare', work, upstream);
  return { upstream, base, heads, docsHead };
}

/** Commits with author and committer dates both `at`, so history is deterministic. */
function execCommit(cwd: string, message: string, at: number) {
  const date = `${at} +0000`;
  execFileSync('git', ['-c', 'commit.gpgsign=false', 'commit', '--quiet', '-m', message], {
    cwd,
    env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

const setPrHead = (upstream: string, pr: number, sha: string) =>
  git(upstream, 'update-ref', `refs/pull/${pr}/head`, sha);

describe('GitHub App end to end (local)', () => {
  let root: string;
  let h: Harness;
  let repo: HarnessRepo;
  let r: ReturnType<typeof makeRepo>;

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), 'ahal-e2e-repo-'));
    r = makeRepo(root);
    repo = {
      upstream: r.upstream,
      fullName: 'acme/widgets',
      githubRepoId: 5_550_001,
      defaultBranch: 'main',
    };
    // No in-process base cache: after the first analysis of a base, every push loads the stored base snapshot.
    h = await startHarness({ repo, scip: false, baseCacheSize: 0 });
    await h.installAndBackfill(WAIT);
  }, 180_000);

  afterAll(async () => {
    await h?.close();
    rmSync(root, { recursive: true, force: true });
  });

  const push = async (
    pr: number,
    i: number,
    head: string,
    action: 'opened' | 'synchronize' | 'closed',
  ) => {
    setPrHead(r.upstream, pr, head);
    return h.deliver(
      'pull_request',
      pullRequestPayload(repo, {
        action,
        number: pr,
        headSha: head,
        baseSha: r.base,
        updatedAt: updatedAt(i),
      }),
    );
  };
  let tieStart = 0;
  const commentsOf = (pr: number) => h.gh.comments.filter((c) => c.prNumber === pr);
  const commentPosts = (pr: number) =>
    h.gh.calls.filter((c) => c.method === 'POST' && c.path.endsWith(`/issues/${pr}/comments`));

  it('a low-risk PR gets a completed neutral check and no comment', async () => {
    await h.setSettings({ commentThreshold: 100 });
    expect(await push(LOW_PR, 0, r.docsHead, 'opened')).toBe(202);
    const check = await h.gh.waitForCompletedCheck(r.docsHead, WAIT);
    expect(check.conclusion).toBe('neutral');
    expect(check.title).toMatch(/risk · \d+\/100/);
    expect(commentsOf(LOW_PR)).toHaveLength(0);
    // B9: the analysis feeds the worker's metrics (check latency, stage timings, job results).
    await h.drain('analyze-pr', WAIT);
    const text = await h.githubApp.metrics.registry.metrics();
    expect(text).toMatch(/ahal_check_latency_seconds_count\{[^}]*\} [1-9]/);
    expect(text).toMatch(/ahal_analysis_stage_seconds_count\{[^}]*stage="head_index"[^}]*\} [1-9]/);
    expect(text).toMatch(/ahal_analysis_stage_seconds_count\{[^}]*stage="publish"[^}]*\} [1-9]/);
    expect(text).toMatch(/ahal_jobs_total\{queue="analyze-pr",result="completed"[^}]*\} [1-9]/);
  });

  it('the base is indexed once, stored, and a stored base gives the same prediction as a fresh index', async () => {
    const prId = pullRequestIdOf(repo.githubRepoId, LOW_PR);
    await h.drain('analyze-pr', WAIT); // the snapshot is stored after the check and comment
    const stored = await withTenant(h.db, h.tenant, (tx) =>
      tx.query<{ semantic: boolean | null }>(
        'SELECT semantic FROM graph_snapshots WHERE commit_sha = $1',
        [r.base],
      ),
    );
    expect(stored.rows).toEqual([{ semantic: false }]); // scip off in this harness: structural
    const before = await withTenant(h.db, h.tenant, (tx) =>
      tx.query<{ id: string; timings: Record<string, number> }>(
        `SELECT p.id, a.timings FROM predictions p JOIN analyses a ON a.prediction_id = p.id
         WHERE p.pr_id = $1 AND p.head_sha = $2`,
        [prId, r.docsHead],
      ),
    );
    expect(before.rows).toHaveLength(1);
    expect(before.rows[0]!.timings.baseIndexMs).toBeGreaterThan(0); // first analysis: indexed fresh
    // Re-run the same head: the base now comes from the store (no cache in this harness).
    const check = h.gh.checkRuns.find((c) => c.headSha === r.docsHead)!;
    expect(
      await h.deliver(
        'check_run',
        checkRunPayload(repo, {
          action: 'rerequested',
          checkRunId: check.id,
          headSha: r.docsHead,
          prNumber: LOW_PR,
          baseSha: r.base,
        }),
      ),
    ).toBe(202);
    await h.drain('analyze-pr', WAIT);
    const after = await withTenant(h.db, h.tenant, (tx) =>
      tx.query<{ id: string; timings: Record<string, number> }>(
        `SELECT p.id, a.timings FROM predictions p JOIN analyses a ON a.prediction_id = p.id
         WHERE p.pr_id = $1 AND p.head_sha = $2`,
        [prId, r.docsHead],
      ),
    );
    // Same inputs, same inputHash, same prediction ID: the stored base is equivalent to the fresh index.
    expect(after.rows.map((x) => x.id)).toEqual(before.rows.map((x) => x.id));
    expect(after.rows[0]!.timings.baseIndexMs).toBe(0);
    expect(after.rows[0]!.timings.baseLoadMs).toBeGreaterThanOrEqual(0);
    const snapshots = await withTenant(h.db, h.tenant, (tx) =>
      tx.query('SELECT 1 FROM graph_snapshots WHERE commit_sha = $1', [r.base]),
    );
    expect(snapshots.rows).toHaveLength(1);
  });

  it('pushes get a check each and one comment, edited in place', async () => {
    await h.setSettings({ commentThreshold: 0 });
    // Someone pastes AHAL's marker into their own comment first: it is never taken for AHAL's comment.
    const spoof = h.gh.addUserComment('acme', 'widgets', PR, '<!-- ahal:report -->\nnot AHAL');
    expect(await push(PR, 1, r.heads[0]!, 'opened')).toBe(202);
    const first = await h.gh.waitForCompletedCheck(r.heads[0]!, WAIT);
    expect(first.conclusion).toBe('neutral');
    expect(first.summary).toContain('### AHAL');
    // 13 commits before the base: low_history tier, structural only (history term 0).
    expect(first.summary).toContain('low history');
    expect(first.summary).toContain('structural-only scoring, the history term is 0');
    await h.drain('analyze-pr', WAIT);
    const ahal = () => commentsOf(PR).filter((c) => c.appId !== null);
    expect(ahal()).toHaveLength(1);

    expect(await push(PR, 2, r.heads[1]!, 'synchronize')).toBe(202);
    await h.gh.waitForCompletedCheck(r.heads[1]!, WAIT);
    await h.drain('analyze-pr', WAIT);
    expect(ahal()).toHaveLength(1);
    expect(commentPosts(PR)).toHaveLength(1);
    expect(spoof.history).toEqual(['<!-- ahal:report -->\nnot AHAL']);
    // Every GitHub call was allowed by the App's declared permissions.
    expect(h.gh.calls.filter((c) => c.status === 403)).toEqual([]);
    const comment = ahal()[0]!;
    expect(comment.history).toHaveLength(2);
    expect(comment.body).toContain(r.heads[1]!.slice(0, 7));
  });

  it('rapid pushes: only the newest head is reported; superseded heads never post', async () => {
    const [h3, h4, h5] = [r.heads[2]!, r.heads[3]!, r.heads[4]!];
    for (const [i, head] of [h3, h4, h5].entries())
      expect(await push(PR, 3 + i, head, 'synchronize')).toBe(202);
    const last = await h.gh.waitForCompletedCheck(h5, WAIT);
    expect(last.conclusion).toBe('neutral');
    await h.drain('analyze-pr', WAIT);
    for (const old of [h3, h4]) {
      for (const run of h.gh.checkRuns.filter((c) => c.headSha === old))
        expect(run.conclusion).toBe('skipped');
      for (const body of commentsOf(PR)
        .filter((c) => c.appId !== null)
        .flatMap((c) => c.history))
        expect(body).not.toContain(old.slice(0, 7));
    }
    const ahal = commentsOf(PR).filter((c) => c.appId !== null);
    expect(ahal).toHaveLength(1);
    expect(ahal[0]!.body).toContain(h5.slice(0, 7));
    // An out-of-order delivery of an older head afterwards changes nothing.
    const writes = h.gh.calls.length;
    expect(await push(PR, 0, r.heads[0]!, 'synchronize')).toBe(202);
    await h.drain('analyze-pr', WAIT);
    expect(h.gh.calls.length).toBe(writes);
  });

  it('re-running the check analyses the same inputs to the same prediction (no new row)', async () => {
    const h5 = r.heads[4]!;
    const prId = pullRequestIdOf(repo.githubRepoId, PR);
    const before = await withTenant(h.db, h.tenant, (tx) =>
      tx.query<{ id: string }>('SELECT id FROM predictions WHERE pr_id = $1 AND head_sha = $2', [
        prId,
        h5,
      ]),
    );
    expect(before.rows).toHaveLength(1);
    const check = h.gh.checkRuns.find((c) => c.headSha === h5 && c.conclusion === 'neutral')!;
    expect(
      await h.deliver(
        'check_run',
        checkRunPayload(repo, {
          action: 'rerequested',
          checkRunId: check.id,
          headSha: h5,
          prNumber: PR,
          baseSha: r.base,
        }),
      ),
    ).toBe(202);
    await h.drain('analyze-pr', WAIT);
    const runs = h.gh.checkRuns.filter((c) => c.headSha === h5 && c.status === 'completed');
    expect(runs.length).toBe(2);
    // Same report; only the link to its own check run differs.
    const withoutRunLink = (s: string | null) => s?.replace(/runs\/\d+/g, 'runs/N');
    expect(withoutRunLink(runs[1]!.summary)).toBe(withoutRunLink(runs[0]!.summary));
    const after = await withTenant(h.db, h.tenant, (tx) =>
      tx.query<{ id: string }>('SELECT id FROM predictions WHERE pr_id = $1 AND head_sha = $2', [
        prId,
        h5,
      ]),
    );
    expect(after.rows).toEqual(before.rows);
  });

  it('the dashboard links to the comment GitHub has, and to none once it is deleted (E10 commentUrl)', async () => {
    const h5 = r.heads[4]!;
    const link = () =>
      withTenant(h.db, h.tenant, (tx) =>
        pullRequestCommentUrl(tx, pullRequestIdOf(repo.githubRepoId, PR), repo.fullName),
      );
    const comment = commentsOf(PR).find((c) => c.appId !== null)!;
    // The exact address GitHub gives for it (`html_url`).
    expect(await link()).toBe(
      `https://github.test/acme/widgets/pull/${PR}#issuecomment-${comment.id}`,
    );
    const rerun = async () => {
      const check = h.gh.checkRuns.filter((c) => c.headSha === h5).at(-1)!;
      const payload = checkRunPayload(repo, {
        action: 'rerequested',
        checkRunId: check.id,
        headSha: h5,
        prNumber: PR,
        baseSha: r.base,
      });
      expect(await h.deliver('check_run', payload)).toBe(202);
      await h.drain('analyze-pr', WAIT);
    };
    // Someone deletes it on GitHub and the PR is now below the threshold, so none is posted again.
    h.gh.comments.splice(h.gh.comments.indexOf(comment), 1);
    await h.setSettings({ commentThreshold: 100 });
    await rerun();
    expect(commentsOf(PR).filter((c) => c.appId !== null)).toHaveLength(0);
    expect(await link()).toBeNull();
    // Above it again: a new comment, a new link.
    await h.setSettings({ commentThreshold: 0 });
    await rerun();
    const fresh = commentsOf(PR).find((c) => c.appId !== null)!;
    expect(await link()).toMatch(new RegExp(`#issuecomment-${fresh.id}$`));
    // Deleted again, and GitHub refuses the new one (a locked conversation): no link to the deleted comment.
    h.gh.comments.splice(h.gh.comments.indexOf(fresh), 1);
    h.gh.refuseNewComments = true;
    try {
      await rerun();
    } finally {
      h.gh.refuseNewComments = false;
    }
    expect(await link()).toBeNull();
    await rerun();
    const last = commentsOf(PR).find((c) => c.appId !== null)!;
    expect(await link()).toMatch(new RegExp(`#issuecomment-${last.id}$`));
  });

  it('Acknowledge works once, and only on an action_required check', async () => {
    const h5 = r.heads[4]!;
    const check = h.gh.checkRuns.filter((c) => c.headSha === h5).at(-1)!;
    const acknowledge = () =>
      h.deliver(
        'check_run',
        checkRunPayload(repo, {
          action: 'requested_action',
          checkRunId: check.id,
          headSha: h5,
          prNumber: PR,
          baseSha: r.base,
        }),
      );
    const audit = async () =>
      (
        await h.db.pool.query<{ actor: string; action: string }>(
          "SELECT actor, action FROM audit_log WHERE action = 'check.acknowledge'",
        )
      ).rows;

    // An advisory (neutral) check has nothing to acknowledge.
    const title = check.title;
    expect(await acknowledge()).toBe(202);
    await h.drain('github-sync', WAIT);
    expect(check.title).toBe(title);
    expect(await audit()).toEqual([]);

    // As if the check had been completed action_required (required_high mode, High risk; that rendering is covered
    // by the renderer snapshots): the first click acknowledges, a second is ignored.
    await withTenant(h.db, h.tenant, (tx) =>
      tx.query("UPDATE analyses SET conclusion = 'action_required' WHERE check_run_id = $1", [
        check.id,
      ]),
    );
    expect(await acknowledge()).toBe(202);
    await h.drain('github-sync', WAIT);
    expect(check.conclusion).toBe('neutral');
    expect(check.title).toBe('High risk · acknowledged by e2e-reviewer');
    expect(check.summary).toContain('Acknowledged by `e2e-reviewer`');
    expect(await acknowledge()).toBe(202);
    await h.drain('github-sync', WAIT);
    expect(await audit()).toEqual([{ actor: 'github:e2e-reviewer', action: 'check.acknowledge' }]);
  });

  it('two pushes in the same second: GitHub decides which head is reported', async () => {
    const [older, newer] = [r.heads[0]!, r.heads[1]!];
    tieStart = Date.now();
    // Both deliveries carry the same updated_at; the newer one happens to arrive first.
    h.gh.pulls.set(TIE_PR, { headSha: newer, open: true });
    setPrHead(r.upstream, TIE_PR, newer);
    expect(await push(TIE_PR, 30, newer, 'opened')).toBe(202);
    expect(await push(TIE_PR, 30, older, 'synchronize')).toBe(202);
    await h.drain('analyze-pr', WAIT);
    const runsOf = (sha: string) =>
      h.gh.checkRuns.filter((c) => c.headSha === sha && c.createdAt >= tieStart);
    expect(runsOf(newer).map((c) => c.conclusion)).toEqual(['neutral']);
    // The older head's job asked GitHub, found it was not current: no check (superseded before it started) or a
    // skipped one, never a report.
    for (const c of runsOf(older)) expect(c.conclusion).toBe('skipped');
    expect(h.gh.calls.some((c) => c.method === 'GET' && c.path.endsWith(`/pulls/${TIE_PR}`))).toBe(
      true,
    );
    const bodies = commentsOf(TIE_PR).flatMap((c) => c.history);
    expect(bodies.length).toBeGreaterThan(0);
    for (const b of bodies) expect(b).not.toContain(older.slice(0, 7));
  });

  it('a closed PR gets nothing more, and its stored state is not reopened by a late job', async () => {
    const head = r.heads[2]!;
    expect(await push(CLOSED_PR, 40, head, 'opened')).toBe(202);
    await h.gh.waitForCompletedCheck(head, WAIT);
    await h.drain('analyze-pr', WAIT);
    expect(await push(CLOSED_PR, 50, head, 'closed')).toBe(202);
    await h.drain('github-sync', WAIT);
    const writes = h.gh.calls.length;
    // A late, older push delivery for the PR: stale, nothing posted, state stays closed.
    expect(await push(CLOSED_PR, 45, r.heads[3]!, 'synchronize')).toBe(202);
    await h.drain('analyze-pr', WAIT);
    expect(h.gh.calls.length).toBe(writes);
    const state = await withTenant(h.db, h.tenant, (tx) =>
      tx.query<{ state: string }>('SELECT state FROM pull_requests WHERE id = $1', [
        pullRequestIdOf(repo.githubRepoId, CLOSED_PR),
      ]),
    );
    expect(state.rows[0]!.state).toBe('closed');
  });

  // B9 resilience. The analyze-pr deps are read per job, so a test can tighten them for one push.
  const analysisOf = async (pr: number, head: string) =>
    (
      await withTenant(h.db, h.tenant, (tx) =>
        tx.query<{ status: string; error: string | null; report_status: string | null }>(
          `SELECT a.status, a.error, p.report->>'status' AS report_status
           FROM analyses a LEFT JOIN predictions p ON p.id = a.prediction_id
           WHERE a.pr_id = $1 AND a.head_sha = $2`,
          [pullRequestIdOf(repo.githubRepoId, pr), head],
        ),
      )
    ).rows;
  const lastCheck = (head: string) => h.gh.checkRuns.filter((c) => c.headSha === head).at(-1)!;

  it('an analysis out of time completes its check neutral, fails, and is dead-lettered', async () => {
    const deps = h.githubApp.app.analyzePr;
    deps.deadlineMs = 1;
    try {
      const head = r.heads[4]!;
      expect(await push(DEADLINE_PR, 60, head, 'opened')).toBe(202);
      await h.drain('analyze-pr', WAIT);
      const check = lastCheck(head);
      expect(check).toMatchObject({ status: 'completed', conclusion: 'neutral' });
      expect(check.summary).toContain('the analysis ran out of time for this push');
      expect(await analysisOf(DEADLINE_PR, head)).toMatchObject([{ status: 'failed' }]);
      const dlq = createDeadLetterQueue(h.redis);
      try {
        const letters = await dlq.getJobs(['waiting']);
        expect(
          letters
            .map((j) => DeadLetterSchema.parse(j.data))
            .filter((d) => d.queue === 'analyze-pr'),
        ).toMatchObject([
          { reason: 'failed_result', error: 'the analysis ran out of time for this push' },
        ]);
      } finally {
        await dlq.close();
      }
    } finally {
      delete deps.deadlineMs;
    }
  });

  it('a head over the analysis byte budget is reported partial with a parse_timeout warning', async () => {
    const deps = h.githubApp.app.analyzePr;
    deps.maxSourceBytes = 10;
    try {
      const head = r.heads[4]!;
      expect(await push(BUDGET_PR, 61, head, 'opened')).toBe(202);
      await h.drain('analyze-pr', WAIT);
      expect(lastCheck(head).conclusion).toBe('neutral');
      expect(await analysisOf(BUDGET_PR, head)).toMatchObject([
        { status: 'partial', report_status: 'partial' },
      ]);
    } finally {
      delete deps.maxSourceBytes;
    }
  });

  it('a repository over its compute budget gets a neutral over_budget check', async () => {
    const month = `${new Date().toISOString().slice(0, 7)}-01`;
    await withTenant(h.db, h.tenant, (tx) =>
      tx.query(
        `INSERT INTO repo_usage (repo_id, month, compute_ms) VALUES ($1, $2, $3)
         ON CONFLICT (repo_id, month) DO UPDATE SET compute_ms = EXCLUDED.compute_ms`,
        [h.repoId, month, 10_000 * 60_000],
      ),
    );
    try {
      const head = r.heads[4]!;
      expect(await push(COMPUTE_PR, 62, head, 'opened')).toBe(202);
      await h.drain('analyze-pr', WAIT);
      expect(lastCheck(head).conclusion).toBe('neutral');
      expect(await analysisOf(COMPUTE_PR, head)).toMatchObject([
        { status: 'over_budget', report_status: 'over_budget' },
      ]);
      expect(await h.githubApp.metrics.registry.metrics()).toMatch(
        /ahal_budget_exceeded_total\{kind="compute"[^}]*\} [1-9]/,
      );
    } finally {
      await withTenant(h.db, h.tenant, (tx) => tx.query('DELETE FROM repo_usage'));
    }
  });

  it('LLM provider down: the report still ships without a summary, only the prompt is charged', async () => {
    const deps = h.githubApp.app.analyzePr;
    await h.setSettings({ llmSummary: true, budget: { llmTokensPerMonth: 10_000 } });
    let promptTokens = 0;
    deps.llm = createLlmGate({
      provider: {
        name: 'down',
        complete: (req) => {
          promptTokens = estimateTokens(req.system) + estimateTokens(req.prompt);
          return Promise.reject(new Error('503 from provider'));
        },
      },
      verify: () => null,
    });
    try {
      const head = r.heads[4]!;
      expect(await push(LLM_DOWN_PR, 63, head, 'opened')).toBe(202);
      await h.drain('analyze-pr', WAIT);
      expect(lastCheck(head).conclusion).toBe('neutral');
      expect(await analysisOf(LLM_DOWN_PR, head)).toMatchObject([{ status: 'completed' }]);
      expect(await h.githubApp.metrics.registry.metrics()).toMatch(
        /ahal_llm_requests_total\{result="error"[^}]*\} 1/,
      );
      const usage = await withTenant(h.db, h.tenant, (tx) =>
        tx.query<{ llm: string }>('SELECT coalesce(sum(llm_tokens), 0) AS llm FROM repo_usage'),
      );
      // The provider may have processed the prompt before failing (ADR 0022); no output is charged.
      expect(Number(usage.rows[0]!.llm)).toBe(promptTokens);
      expect(promptTokens).toBeGreaterThan(0);
    } finally {
      delete deps.llm;
      await h.setSettings({});
      await withTenant(h.db, h.tenant, (tx) => tx.query('DELETE FROM repo_usage'));
    }
  });

  it('LLM answering: only the verified sentence is stored, and its tokens are charged to the month', async () => {
    const deps = h.githubApp.app.analyzePr;
    await h.setSettings({ llmSummary: true, budget: { llmTokensPerMonth: 10_000 } });
    const prompts: string[] = [];
    let truth = '';
    deps.llm = createLlmGate({
      provider: {
        name: 'fake',
        complete: (req) => {
          prompts.push(req.prompt);
          const facts = JSON.parse(req.prompt) as { score: number; band: string };
          truth = `The risk score is ${facts.score}, a ${facts.band} risk.`;
          // One true sentence, one hallucinated symbol and path.
          return Promise.resolve({
            text: `${truth} It also breaks \`ledgerQuotaSync\` in src/billing/ledger.ts.`,
            inputTokens: 70,
            outputTokens: 30,
          });
        },
      },
    });
    try {
      const head = r.heads[4]!;
      expect(await push(LLM_OK_PR, 64, head, 'opened')).toBe(202);
      await h.drain('analyze-pr', WAIT);
      const rows = await withTenant(h.db, h.tenant, (tx) =>
        tx.query<{ summary: unknown }>(
          `SELECT p.report->'summary' AS summary FROM analyses a JOIN predictions p ON p.id = a.prediction_id
           WHERE a.pr_id = $1`,
          [pullRequestIdOf(repo.githubRepoId, LLM_OK_PR)],
        ),
      );
      expect(truth).not.toBe('');
      expect(rows.rows).toEqual([{ summary: { text: truth, verified: true } }]);
      const usage = await withTenant(h.db, h.tenant, (tx) =>
        tx.query<{ llm: string }>('SELECT coalesce(sum(llm_tokens), 0) AS llm FROM repo_usage'),
      );
      expect(Number(usage.rows[0]!.llm)).toBe(100);
      expect(await h.githubApp.metrics.registry.metrics()).toMatch(
        /ahal_llm_guardrail_total\{reason="unsupported_claim"[^}]*\} 1/,
      );
      // Computed facts only: no file contents in what was sent.
      expect(prompts).toHaveLength(1);
      expect(prompts[0]).not.toContain('export function');
    } finally {
      delete deps.llm;
      await h.setSettings({});
      await withTenant(h.db, h.tenant, (tx) => tx.query('DELETE FROM repo_usage'));
    }
  });

  it('published weights: the analysis scores with the active version and reports it calibrated', async () => {
    const deps = h.githubApp.app.analyzePr;
    // The default resolver caches for 5 minutes; read the table on every job here.
    deps.weights = (name) => activeWeights(h.db, name);
    const terms = {
      fan_in: 0,
      depth: 0,
      public_surface: 0,
      test_gap: 0,
      history: 0,
      uncertainty: 0,
      size: 0,
    };
    const bins = [{ lower: 0, upper: 1, n: 60, meanPredicted: 0.12, observed: 0.12 }];
    const weight = (scope: 'pooled' | 'repo', version: string, ece: number) => ({
      scope,
      repo: scope === 'repo' ? 'acme/widgets' : null,
      version,
      intercept: -2,
      terms: { ...terms, size: 0.5 },
      calibrated: true,
      ece,
      eceInterval: [0, ece * 2],
      reliability: bins,
      n: { fit: 140, evaluation: 60 },
      positives: { fit: 20, evaluation: 7 },
    });
    try {
      await publishCalibration(
        h.db,
        {
          v: 1,
          input: { rows: 200, sha256: 'c'.repeat(64) },
          weights: [weight('pooled', 'pooled-e2e', 0.2), weight('repo', 'repo-widgets-e2e', 0.02)],
        },
        { repoKey: (x) => x, activate: true },
      );
      expect(await push(WEIGHTS_PR, 65, r.heads[3]!, 'opened')).toBe(202);
      await h.drain('analyze-pr', WAIT);
      const rows = await withTenant(h.db, h.tenant, (tx) =>
        tx.query<{ risk: { weightsVersion: string; calibrated: boolean } }>(
          `SELECT p.report->'risk' AS risk FROM analyses a JOIN predictions p ON p.id = a.prediction_id
           WHERE a.pr_id = $1`,
          [pullRequestIdOf(repo.githubRepoId, WEIGHTS_PR)],
        ),
      );
      expect(rows.rows.map((x) => [x.risk.weightsVersion, x.risk.calibrated])).toEqual([
        ['repo-widgets-e2e', true],
      ]);
    } finally {
      delete deps.weights;
      await h.db.pool.query('DELETE FROM calibration_runs');
    }
  });
});
