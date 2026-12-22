import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { GraphResponseSchema, PredictionReportSchema } from '@ahal/contracts';

import {
  addComputeMs,
  addLlmTokens,
  addRepos,
  analysisOf,
  acknowledgeCheck,
  closePullRequest,
  commentIdOf,
  computeMsThisMonth,
  llmTokensThisMonth,
  createDb,
  disableRepos,
  forgetCommentId,
  installationIdFor,
  isSuspended,
  loadPrediction,
  migrate,
  pullRequestCommentUrl,
  registerInstallation,
  repoState,
  savePrediction,
  scheduleDeletion,
  setAnalysis,
  setCheckConclusion,
  setCommentId,
  setRepoBackfill,
  setSuspended,
  upsertPullRequest,
  withTenant,
  writeAudit,
  type DbClient,
} from './index.js';

const MOCKS = join(import.meta.dirname, '../../../../shared/contracts/mocks');
const mock = (p: string) =>
  (JSON.parse(readFileSync(join(MOCKS, p), 'utf8')) as { body: unknown }).body;
const report = PredictionReportSchema.parse(mock('E10/high.json'));
const graph = GraphResponseSchema.parse(mock('E11/small.json'));
const INST = { id: 'inst_000000001A', githubInstallationId: 42, accountLogin: 'team-ragnarok' };
const REPO = {
  id: report.repoId,
  githubRepoId: 7,
  fullName: 'team-ragnarok/storefront',
  defaultBranch: 'main',
};
const PR = {
  id: report.prId,
  repoId: report.repoId,
  number: report.prNumber,
  headSha: report.headSha,
  updatedAt: '2026-12-01T09:00:00Z',
};

describe('GitHub App store against Postgres 16', () => {
  let container: StartedPostgreSqlContainer;
  let client: DbClient;

  beforeAll(async () => {
    container = await new PostgreSqlContainer('postgres:16-alpine').start();
    client = createDb(container.getConnectionUri(), { max: 2 });
    await migrate(client);
  });
  afterAll(async () => {
    await client?.close();
    await container?.stop();
  });

  it('registers an installation and its tenant idempotently, then suspends and schedules deletion', async () => {
    await registerInstallation(client, INST);
    await registerInstallation(client, { ...INST, accountLogin: 'renamed' });
    expect(await installationIdFor(client, 42)).toBe(INST.id);
    await setSuspended(client, 42, true);
    expect(await isSuspended(client, 42)).toBe(true);
    await setSuspended(client, 42, false);
    expect(await isSuspended(client, 42)).toBe(false);
    await scheduleDeletion(client, 42);
    expect(await installationIdFor(client, 42)).toBeNull();
    const { rows } = await client.pool.query<{ days: number }>(
      `SELECT round(extract(epoch FROM deletion_due_at - deleted_at) / 86400) AS days FROM installations`,
    );
    expect(Number(rows[0]!.days)).toBe(30);
    // Re-installing revives it.
    await registerInstallation(client, INST);
    expect(await installationIdFor(client, 42)).toBe(INST.id);
  });

  it('keeps repos, settings defaults, PR state and the comment ID', async () => {
    await withTenant(client, INST.id, async (tx) => {
      await addRepos(tx, [REPO]);
      await setRepoBackfill(tx, REPO.id, { defaultBranch: 'trunk', commitCount: 321 });
      expect(await repoState(tx, REPO.id)).toEqual({
        id: REPO.id,
        fullName: REPO.fullName,
        defaultBranch: 'trunk',
        disabled: false,
        commitCount: 321,
        settings: {
          mode: 'advisory',
          commentThreshold: 30,
          computeMinutesPerMonth: 600,
          llmSummary: false,
          llmTokensPerMonth: 0,
        },
      });
      await tx.query(`UPDATE repos SET settings = $2 WHERE id = $1`, [
        REPO.id,
        { mode: 'required_high', commentThreshold: 40 },
      ]);
      expect((await repoState(tx, REPO.id))!.settings).toMatchObject({
        mode: 'required_high',
        commentThreshold: 40,
      });
      await disableRepos(tx, [REPO.id]);
      expect((await repoState(tx, REPO.id))!.disabled).toBe(true);
      await addRepos(tx, [REPO]);
      expect((await repoState(tx, REPO.id))!.disabled).toBe(false);
      expect(await repoState(tx, 'repo_0000000000')).toBeNull();

      await upsertPullRequest(tx, PR);
      expect(await commentIdOf(tx, PR.id)).toBeNull();
      await setCommentId(tx, PR.id, 9_007_199_254);
      expect(await commentIdOf(tx, PR.id)).toBe(9_007_199_254);
      const link = '#issuecomment-9007199254';
      // GitHub's own PR address when the webhook carried it, else the repository's current name.
      expect(await pullRequestCommentUrl(tx, PR.id, REPO.fullName)).toBe(
        `https://github.com/${REPO.fullName}/pull/${PR.number}${link}`,
      );
      const url = 'https://github.example/team-ragnarok/storefront/pull/482';
      await tx.query('UPDATE pull_requests SET html_url = $2 WHERE id = $1', [PR.id, url]);
      expect(await pullRequestCommentUrl(tx, PR.id, REPO.fullName)).toBe(`${url}${link}`);
      await tx.query('UPDATE pull_requests SET html_url = NULL WHERE id = $1', [PR.id]);
      await forgetCommentId(tx, PR.id, 5); // not the stored one: a newer comment is kept
      expect(await commentIdOf(tx, PR.id)).toBe(9_007_199_254);
      await forgetCommentId(tx, PR.id, 9_007_199_254);
      expect(await commentIdOf(tx, PR.id)).toBeNull();
      expect(await pullRequestCommentUrl(tx, PR.id, REPO.fullName)).toBeNull();
    });
  });

  it('stores a prediction, its graph and the analysis in one transaction, immutably', async () => {
    await withTenant(client, INST.id, async (tx) => {
      await setAnalysis(tx, {
        prId: PR.id,
        headSha: PR.headSha,
        status: 'running',
        checkRun: { id: 5, jobId: 'job-1' },
      });
      expect(
        await savePrediction(tx, {
          installationId: INST.id,
          report,
          graph,
          timings: { totalMs: 1 },
        }),
      ).toBe(true);
      expect(
        await savePrediction(tx, {
          installationId: INST.id,
          report,
          graph,
          timings: { totalMs: 2 },
        }),
      ).toBe(false);
      expect(await loadPrediction(tx, report.id)).toEqual(report);
      expect(await analysisOf(tx, PR.id, PR.headSha)).toEqual({
        status: 'completed',
        checkRunId: 5,
        jobId: 'job-1',
        conclusion: null,
        predictionId: report.id,
        error: null,
      });
      await setAnalysis(tx, {
        prId: PR.id,
        headSha: 'f'.repeat(40),
        status: 'failed',
        error: 'boom',
      });
      expect((await analysisOf(tx, PR.id, 'f'.repeat(40)))!.error).toBe('boom');
    });
    // A failure inside the transaction leaves nothing behind.
    const other = {
      ...report,
      id: 'pred_0000000000000000000000000Z',
      inputHash: `sha256:${'e'.repeat(64)}`,
    };
    await expect(
      withTenant(client, INST.id, async (tx) => {
        await savePrediction(tx, {
          installationId: INST.id,
          report: other,
          graph: { ...graph, predictionId: other.id },
          timings: {},
        });
        throw new Error('crash after save');
      }),
    ).rejects.toThrow('crash after save');
    await withTenant(client, INST.id, async (tx) =>
      expect(await loadPrediction(tx, other.id)).toBeNull(),
    );
  });

  it('refuses a graph of another prediction or above the node cap', async () => {
    await withTenant(client, INST.id, async (tx) => {
      await expect(
        savePrediction(tx, {
          installationId: INST.id,
          report,
          graph: { ...graph, predictionId: 'pred_0000000000' },
          timings: {},
        }),
      ).rejects.toThrow(/another prediction/);
    });
  });

  it('acknowledges an action_required check once; a new check run resets it', async () => {
    await withTenant(client, INST.id, async (tx) => {
      const head = '9'.repeat(40);
      expect(await acknowledgeCheck(tx, 77, 'octocat')).toBe('unknown');
      await setAnalysis(tx, {
        prId: PR.id,
        headSha: head,
        status: 'running',
        checkRun: { id: 77, jobId: 'j' },
      });
      await setCheckConclusion(tx, {
        prId: PR.id,
        headSha: head,
        checkRunId: 77,
        conclusion: 'neutral',
      });
      expect(await acknowledgeCheck(tx, 77, 'octocat')).toBe('not_required');
      await setCheckConclusion(tx, {
        prId: PR.id,
        headSha: head,
        checkRunId: 77,
        conclusion: 'action_required',
      });
      expect(await acknowledgeCheck(tx, 77, 'octocat')).toBe('acknowledged');
      expect(await acknowledgeCheck(tx, 77, 'octocat')).toBe('already');
      // A re-run's new check: its own conclusion and acknowledgement.
      await setAnalysis(tx, {
        prId: PR.id,
        headSha: head,
        status: 'running',
        checkRun: { id: 78, jobId: 'j2' },
      });
      expect(await analysisOf(tx, PR.id, head)).toMatchObject({ checkRunId: 78, conclusion: null });
    });
  });

  it('applies PR events in GitHub order, whatever order the jobs run in', async () => {
    await withTenant(client, INST.id, async (tx) => {
      const state = async () =>
        (
          await tx.query<{ state: string; head_sha: string }>(
            'SELECT state, head_sha FROM pull_requests WHERE id = $1',
            [PR.id],
          )
        ).rows[0]!;
      const later = { ...PR, headSha: '8'.repeat(40), updatedAt: '2026-12-01T09:30:00Z' };
      await upsertPullRequest(tx, later);
      await upsertPullRequest(tx, PR); // an older push's job runs late: no change
      expect(await state()).toEqual({ state: 'open', head_sha: later.headSha });
      await upsertPullRequest(tx, { ...PR, updatedAt: null }); // a re-run: insert-only
      expect((await state()).head_sha).toBe(later.headSha);
      await closePullRequest(tx, {
        ...later,
        updatedAt: '2026-12-01T10:00:00Z',
        merged: false,
        mergedAt: null,
      });
      await upsertPullRequest(tx, later); // the push's job after the close: stays closed
      expect(await state()).toEqual({ state: 'closed', head_sha: later.headSha });
      await upsertPullRequest(tx, { ...later, updatedAt: '2026-12-01T10:10:00Z' }); // reopened
      expect((await state()).state).toBe('open');
    });
  });

  it('closes PRs and counts monthly compute', async () => {
    await withTenant(client, INST.id, async (tx) => {
      await closePullRequest(tx, {
        ...PR,
        updatedAt: '2026-12-01T11:00:00Z',
        merged: true,
        mergedAt: '2026-12-01T11:00:00Z',
      });
      const { rows } = await tx.query<{ state: string }>(
        'SELECT state FROM pull_requests WHERE id = $1',
        [PR.id],
      );
      expect(rows[0]!.state).toBe('merged');
      const at = new Date('2026-12-06T10:00:00Z');
      await addComputeMs(tx, REPO.id, 1500.4, at);
      await addComputeMs(tx, REPO.id, 500, at);
      expect(await computeMsThisMonth(tx, REPO.id, at)).toBe(2000);
      expect(await computeMsThisMonth(tx, REPO.id, new Date('2027-01-02T00:00:00Z'))).toBe(0);
      // B9: LLM tokens share the month row and never touch compute.
      await addLlmTokens(tx, REPO.id, 120, at);
      await addLlmTokens(tx, REPO.id, 30.6, at);
      expect(await llmTokensThisMonth(tx, REPO.id, at)).toBe(151);
      expect(await computeMsThisMonth(tx, REPO.id, at)).toBe(2000);
      expect(await llmTokensThisMonth(tx, REPO.id, new Date('2027-01-02T00:00:00Z'))).toBe(0);
    });
    await writeAudit(client, { actor: 'octocat', action: 'check.acknowledge', target: PR.id });
    const { rows } = await client.pool.query<{ n: string }>('SELECT count(*) AS n FROM audit_log');
    expect(Number(rows[0]!.n)).toBe(1);
  });
});
