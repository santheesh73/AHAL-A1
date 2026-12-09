import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { GraphResponseSchema, PredictionReportSchema } from '@ahal/contracts';

import {
  addRepos,
  closePullRequest,
  createDb,
  isPrHeadRun,
  lockOutcomeWindow,
  migrate,
  openOutcomeWindow,
  outcomeCompleteness,
  outcomeFacts,
  outcomesOf,
  registerInstallation,
  saveCiRun,
  saveOutcomes,
  savePrediction,
  testFileDurations,
  upsertPullRequest,
  windowCandidate,
  windowsToTrack,
  withTenant,
  type CiRunRecord,
  type DbClient,
  type TenantTx,
  type WindowCandidate,
} from './index.js';

const MOCKS = join(import.meta.dirname, '../../../../shared/contracts/mocks');
const mock = (p: string) =>
  (JSON.parse(readFileSync(join(MOCKS, p), 'utf8')) as { body: unknown }).body;
const base = PredictionReportSchema.parse(mock('E10/high.json'));
const graph0 = GraphResponseSchema.parse(mock('E11/small.json'));
const INST = { id: 'inst_000000001B', githubInstallationId: 43, accountLogin: 'team-ragnarok' };
const sha = (c: string) => c.repeat(40);
const HEAD_A = sha('a');
const HEAD_B = sha('b');
const MERGE = sha('c');
const REPO = {
  id: base.repoId,
  githubRepoId: 8,
  fullName: 'team-ragnarok/storefront',
  defaultBranch: 'main',
};
const PR = { id: base.prId, repoId: base.repoId, number: base.prNumber };
const MERGED_AT = '2026-12-01T12:00:00.000Z';
const CLOSES_AT = '2026-12-15T12:00:00.000Z';

const prediction = (id: string, headSha: string, createdAt: string) => {
  // The input hash differs per head (predictions are unique per PR and input hash).
  const inputHash = `sha256:${createHash('sha256').update(id).digest('hex')}`;
  const report = { ...base, id, headSha, createdAt, inputHash };
  return { report, graph: { ...graph0, predictionId: id } };
};

const run = (over: Partial<CiRunRecord> & Pick<CiRunRecord, 'id' | 'headSha'>): CiRunRecord => ({
  repoId: REPO.id,
  workflowName: 'CI',
  headBranch: 'main',
  event: 'push',
  attempt: 1,
  conclusion: 'success',
  onDefaultBranch: true,
  prNumbers: [],
  startedAt: '2026-11-20T10:00:00Z',
  completedAt: '2026-11-20T10:05:00Z',
  durationMs: 300_000,
  testsStatus: 'none',
  ...over,
});

/** A mined first-parent commit (B3 columns). */
async function commit(tx: TenantTx, s: string, seq: number, at: string, prNumber: number | null) {
  await tx.query(
    `INSERT INTO commits (repo_id, sha, committed_at, seq, parent_shas, authored_at, is_bot, is_mass, is_revert,
       pr_number) VALUES ($1, $2, $3, $4, '{}', $3, false, false, false, $5)`,
    [REPO.id, s, at, seq, prNumber],
  );
}

async function link(
  tx: TenantTx,
  fix: string,
  inducing: string,
  method: string,
  knownAt: string,
  files: string[],
) {
  await tx.query(
    `INSERT INTO bug_links (repo_id, fix_sha, inducing_sha, method, confidence, files, known_at)
     VALUES ($1, $2, $3, $4, 'high', $5, $6)`,
    [REPO.id, fix, inducing, method, files, knownAt],
  );
}

describe('outcome store against Postgres 16', () => {
  let container: StartedPostgreSqlContainer;
  let client: DbClient;
  const tenant = <T>(fn: (tx: TenantTx) => Promise<T>) => withTenant(client, INST.id, fn);

  beforeAll(async () => {
    container = await new PostgreSqlContainer('postgres:16-alpine').start();
    client = createDb(container.getConnectionUri(), { max: 2 });
    await migrate(client);
    await registerInstallation(client, INST);
    await tenant(async (tx) => {
      await addRepos(tx, [REPO]);
      await upsertPullRequest(tx, { ...PR, headSha: HEAD_A, updatedAt: '2026-11-30T09:00:00Z' });
      const p = prediction('pred_01JDA1P9QA', HEAD_A, '2026-11-30T09:10:00Z');
      await savePrediction(tx, { installationId: INST.id, ...p, timings: {} });
    });
  }, 120_000);
  afterAll(async () => {
    await client?.close();
    await container?.stop();
  });

  it('keeps runs of analysed heads, replaces earlier attempts and drops stale ones', async () => {
    await tenant(async (tx) => {
      expect(await isPrHeadRun(tx, REPO.id, HEAD_A, [])).toBe(true);
      expect(await isPrHeadRun(tx, REPO.id, sha('9'), [])).toBe(false);
      // GitHub lists the PR for the run (its head moved, or the analysis has not started): kept.
      expect(await isPrHeadRun(tx, REPO.id, sha('9'), [PR.number])).toBe(true);
      expect(await isPrHeadRun(tx, REPO.id, sha('9'), [PR.number + 1000])).toBe(false);
      const first = run({
        id: 501,
        headSha: HEAD_A,
        event: 'pull_request',
        headBranch: 'feature',
        onDefaultBranch: false,
        conclusion: 'failure',
        testsStatus: 'parsed',
      });
      expect(
        await saveCiRun(
          tx,
          first,
          [
            {
              id: 9001,
              name: 'test',
              conclusion: 'failure',
              startedAt: null,
              completedAt: null,
              durationMs: 1,
            },
          ],
          [{ file: 'a.test.ts', suite: 's', name: 'n', status: 'failed', durationMs: 5 }],
        ),
      ).toBe('stored');
      expect(await saveCiRun(tx, { ...first, attempt: 2, conclusion: 'success' }, [], [])).toBe(
        'stored',
      );
      expect(await saveCiRun(tx, first, [], [])).toBe('stale');
      const { rows } = await tx.query(
        `SELECT r.attempt, r.conclusion, (SELECT count(*) FROM ci_jobs WHERE run_id = r.id)::int AS jobs,
           (SELECT count(*) FROM ci_tests WHERE run_id = r.id)::int AS tests FROM ci_runs r WHERE id = 501`,
      );
      expect(rows).toEqual([{ attempt: 2, conclusion: 'success', jobs: 0, tests: 0 }]);
      // A pr_head failure for the linking test (attempt 1 only).
      await saveCiRun(
        tx,
        run({
          id: 502,
          headSha: HEAD_A,
          event: 'pull_request',
          headBranch: 'feature',
          onDefaultBranch: false,
          conclusion: 'failure',
          workflowName: 'Lint',
        }),
        [
          {
            id: 9002,
            name: 'eslint',
            conclusion: 'failure',
            startedAt: null,
            completedAt: null,
            durationMs: 1,
          },
        ],
        [],
      );
    });
  });

  it('opens a window for the merged PR’s best prediction and replaces it while open', async () => {
    let cand: WindowCandidate | { skip: string } = await tenant((tx) => windowCandidate(tx, PR.id));
    expect(cand).toEqual({ skip: 'not_merged' });
    await tenant((tx) =>
      closePullRequest(tx, {
        ...PR,
        headSha: HEAD_B,
        merged: true,
        mergedAt: MERGED_AT,
        mergeCommitSha: MERGE,
        updatedAt: '2026-12-01T12:00:01Z',
      }),
    );
    cand = await tenant((tx) => windowCandidate(tx, PR.id));
    expect(cand).toMatchObject({ predictionId: 'pred_01JDA1P9QA', headMatches: false });
    const w1 = await tenant((tx) => openOutcomeWindow(tx, cand as WindowCandidate));
    expect(w1).toMatchObject({ closesAt: CLOSES_AT, closedAt: null, headMatches: false });

    // The merged head's analysis finishes after the merge: its prediction takes the window over.
    await tenant((tx) =>
      savePrediction(tx, {
        installationId: INST.id,
        ...prediction('pred_01JDA1P9QB', HEAD_B, '2026-12-01T11:00:00Z'),
        timings: {},
      }),
    );
    cand = await tenant((tx) => windowCandidate(tx, PR.id));
    expect(cand).toMatchObject({ predictionId: 'pred_01JDA1P9QB', headMatches: true });
    const w2 = await tenant((tx) => openOutcomeWindow(tx, cand as WindowCandidate));
    expect(w2).toMatchObject({ predictionId: 'pred_01JDA1P9QB', mergeSha: MERGE });
    const { rows } = await tenant((tx) => tx.query('SELECT prediction_id FROM outcome_windows'));
    expect(rows).toEqual([{ prediction_id: 'pred_01JDA1P9QB' }]);
  });

  it('gathers the window’s facts: head runs, the merge and 10 later commits, links known in the window', async () => {
    await tenant(async (tx) => {
      await commit(tx, sha('0'), 4, '2026-11-30T00:00:00Z', null);
      await commit(tx, MERGE, 5, MERGED_AT, PR.number);
      // 12 later commits, one a day from Dec 2; the 11th and 12th are past the 10-commit horizon.
      const later = Array.from({ length: 12 }, (_, i) => (0xd0 + i).toString(16).repeat(20));
      for (const [i, s] of later.entries())
        await commit(tx, s, 6 + i, `2026-12-${String(2 + i).padStart(2, '0')}T08:00:00Z`, null);
      // A PR commit outside the first-parent line, attributed through GitHub (SZZ step 4 cache).
      await tx.query(
        `INSERT INTO commits (repo_id, sha, committed_at, github_pr) VALUES ($1, $2, $3, $4)`,
        [REPO.id, sha('e'), '2026-11-30T08:00:00Z', PR.number],
      );
      await link(tx, later[1]!, MERGE, 'revert', '2026-12-03T08:00:00Z', ['src/a.ts']);
      await link(tx, later[2]!, sha('e'), 'szz', '2026-12-04T08:00:00Z', ['src/b.ts']);
      await link(tx, later[11]!, MERGE, 'hotfix', '2026-12-16T08:00:00Z', ['src/c.ts']); // after closes_at
      await link(tx, later[3]!, sha('0'), 'szz', '2026-12-05T08:00:00Z', ['src/d.ts']); // not the PR's commit
      await saveCiRun(tx, run({ id: 601, headSha: MERGE, conclusion: 'success' }), [], []);
      await saveCiRun(tx, run({ id: 602, headSha: later[2]!, conclusion: 'failure' }), [], []);
      await saveCiRun(tx, run({ id: 603, headSha: later[10]!, conclusion: 'failure' }), [], []);
      await tx.query(
        `INSERT INTO history_state (repo_id, head_sha, head_seq, last_run) VALUES ($1, $2, 17, '{}')`,
        [REPO.id, later[11]],
      );

      const f = (await outcomeFacts(tx, 'pred_01JDA1P9QB'))!;
      expect(f.predictedHead).toBe(HEAD_B);
      expect(f.headRuns).toEqual([]); // HEAD_B had no runs; HEAD_A's belong to the superseded prediction
      expect(f.postMergeCommits.map((c) => c.position)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
      expect(f.postMergeCommits[3]!.sha).toBe(later[2]);
      expect(f.postMergeRuns.map((r) => [r.id, r.conclusion])).toEqual([
        [601, 'success'],
        [602, 'failure'],
      ]);
      expect(f.bugLinks.map((l) => [l.fixSha, l.method])).toEqual([
        [later[1], 'revert'],
        [later[2], 'szz'],
      ]);
      expect(f.history).toEqual({
        headSha: later[11],
        headSeq: 17,
        headCommittedAt: '2026-12-13T08:00:00.000Z',
      });

      expect(await outcomeFacts(tx, 'pred_01JDA1P9QA')).toBeNull();
    });
  });

  it('replaces outcomes until the window closes, then keeps it final', async () => {
    const o = {
      type: 'revert' as const,
      phase: 'post_merge' as const,
      ref: sha('1'),
      files: ['src/a.ts'],
      observedAt: '2026-12-03T08:00:00.000Z',
      detail: { method: 'revert' },
    };
    await tenant(async (tx) => {
      expect(
        await saveOutcomes(tx, 'pred_01JDA1P9QB', [o, { ...o, ref: sha('2') }], {
          close: false,
          pendingReason: 'history_behind',
        }),
      ).toBe(true);
      expect(await saveOutcomes(tx, 'pred_01JDA1P9QB', [o], { close: true, at: CLOSES_AT })).toBe(
        true,
      );
      expect(await saveOutcomes(tx, 'pred_01JDA1P9QB', [], { close: true, at: CLOSES_AT })).toBe(
        false,
      );
      expect(await outcomesOf(tx, 'pred_01JDA1P9QB')).toEqual([o]);
      // A closed window is not replaced by a later candidate either.
      const w = await openOutcomeWindow(tx, {
        predictionId: 'pred_01JDA1P9QA',
        prId: PR.id,
        repoId: REPO.id,
        prNumber: PR.number,
        mergeSha: MERGE,
        mergedAt: MERGED_AT,
        headMatches: false,
      });
      expect(w).toMatchObject({ predictionId: 'pred_01JDA1P9QB', closedAt: CLOSES_AT });
    });
  });

  it('reports completeness: due, closed, overdue windows and merged PRs without one', async () => {
    await tenant(async (tx) => {
      // A second merged PR with a prediction and no window, and a third whose window is overdue.
      for (const [n, id, head] of [
        [900, 'pr_01JDA1K2M4', sha('4')],
        [901, 'pr_01JDA1K2M5', sha('5')],
      ] as const) {
        await upsertPullRequest(tx, {
          id,
          repoId: REPO.id,
          number: n,
          headSha: head,
          updatedAt: '2026-11-01T00:00:00Z',
        });
        const p = prediction(`pred_01JDA1P9${n}`, head, '2026-11-01T00:00:00Z');
        await savePrediction(tx, {
          installationId: INST.id,
          report: { ...p.report, prId: id, prNumber: n },
          graph: p.graph,
          timings: {},
        });
        await closePullRequest(tx, {
          id,
          repoId: REPO.id,
          number: n,
          headSha: head,
          merged: true,
          mergedAt: '2026-11-02T00:00:00Z',
          mergeCommitSha: sha('6'),
          updatedAt: '2026-11-02T00:00:01Z',
        });
      }
      // Merged before B8 stored merge commits, and merged into a release branch: neither can have a window.
      for (const [n, id, head, mergeSha] of [
        [902, 'pr_01JDA1K2M6', sha('7'), undefined],
        [903, 'pr_01JDA1K2M7', sha('8'), sha('6')],
      ] as const) {
        await upsertPullRequest(tx, {
          id,
          repoId: REPO.id,
          number: n,
          headSha: head,
          updatedAt: '2026-11-01T00:00:00Z',
        });
        const p = prediction(`pred_01JDA1P9${n}`, head, '2026-11-01T00:00:00Z');
        await savePrediction(tx, {
          installationId: INST.id,
          report: { ...p.report, prId: id, prNumber: n },
          graph: p.graph,
          timings: {},
        });
        await closePullRequest(tx, {
          id,
          repoId: REPO.id,
          number: n,
          headSha: head,
          merged: true,
          mergedAt: '2026-11-02T00:00:00Z',
          ...(mergeSha ? { mergeCommitSha: mergeSha } : {}),
          updatedAt: '2026-11-02T00:00:01Z',
        });
      }
      await tx.query(`UPDATE pull_requests SET base_ref = 'release' WHERE id = 'pr_01JDA1K2M7'`);
      expect(await windowCandidate(tx, 'pr_01JDA1K2M6')).toEqual({ skip: 'no_merge_sha' });
      expect(await windowCandidate(tx, 'pr_01JDA1K2M7')).toEqual({ skip: 'not_default_base' });

      const c = (await windowCandidate(tx, 'pr_01JDA1K2M5')) as WindowCandidate;
      await openOutcomeWindow(tx, c);
      await saveOutcomes(tx, c.predictionId, [], { close: false, pendingReason: 'history_behind' });

      const tracked = await windowsToTrack(tx);
      expect(tracked).toEqual({
        open: [{ predictionId: 'pred_01JDA1P9901', repoId: REPO.id }],
        unopened: ['pr_01JDA1K2M4'],
      });
      const report = await outcomeCompleteness(tx, new Date('2026-12-20T00:00:00Z'));
      expect(report).toEqual({
        due: 2,
        closed: 1,
        overdue: [
          {
            predictionId: 'pred_01JDA1P9901',
            closesAt: '2026-11-16T00:00:00.000Z',
            pendingReason: 'history_behind',
          },
        ],
        mergedWithoutWindow: ['pr_01JDA1K2M4'],
        mergedWithoutMergeSha: 1,
      });
      // The window lock: open → true; a closed window or none → false.
      expect(await lockOutcomeWindow(tx, 'pred_01JDA1P9901')).toBe(true);
      expect(await lockOutcomeWindow(tx, 'pred_01JDA1P9QB')).toBe(false);
      expect(await lockOutcomeWindow(tx, 'pred_unknown')).toBe(false);
    });
  });

  it('takes per-file median durations from default-branch runs before the cutoff only', async () => {
    await tenant(async (tx) => {
      const tests = (ms: number) => [
        { file: 'a.test.ts', suite: 'a', name: '1', status: 'passed' as const, durationMs: ms },
        { file: 'a.test.ts', suite: 'a', name: '2', status: 'failed' as const, durationMs: ms },
        { file: 'b.test.ts', suite: 'b', name: '1', status: 'skipped' as const, durationMs: 999 },
        { file: null, suite: 'c', name: '1', status: 'passed' as const, durationMs: 50 },
      ];
      const parsed = { testsStatus: 'parsed' as const };
      await saveCiRun(
        tx,
        run({ id: 701, headSha: sha('7'), completedAt: '2026-11-10T00:00:00Z', ...parsed }),
        [],
        tests(100),
      );
      await saveCiRun(
        tx,
        run({ id: 702, headSha: sha('7'), completedAt: '2026-11-11T00:00:00Z', ...parsed }),
        [],
        tests(200),
      );
      await saveCiRun(
        tx,
        run({ id: 703, headSha: sha('7'), completedAt: '2026-11-12T00:00:00Z', ...parsed }),
        [],
        tests(400),
      );
      // After the cutoff, and a PR run: both ignored.
      await saveCiRun(
        tx,
        run({ id: 704, headSha: sha('7'), completedAt: '2026-11-20T00:00:00Z', ...parsed }),
        [],
        tests(9_000),
      );
      await saveCiRun(
        tx,
        run({
          id: 705,
          headSha: HEAD_A,
          onDefaultBranch: false,
          completedAt: '2026-11-10T00:00:00Z',
          ...parsed,
        }),
        [],
        tests(9_000),
      );
      const d = await testFileDurations(tx, REPO.id, new Date('2026-11-15T00:00:00Z'));
      expect([...d]).toEqual([['a.test.ts', 400]]);
    });
  });
});
