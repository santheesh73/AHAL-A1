// 'analyze-pr' processor (B6, ADR 0016): one PR head → one prediction → one check run and at most one PR comment.
//
// Supersede (FR-02): before every GitHub write the job re-reads the PR's latest head (set by the webhook). Once a newer
// head exists, this job writes no report anywhere: a check it already created is closed as `skipped`, and the comment
// is never touched. Never fail the customer's build: the check is `neutral` (or `action_required` in `required_high`
// mode for High risk), and an internal error completes it `neutral` with a short note.
import { createHash } from 'node:crypto';

import type { Job } from 'bullmq';

import {
  predictionIdOf,
  pullRequestIdOf,
  type PredictionReport,
  type PredictionWarning,
} from '@ahal/contracts';
import {
  addComputeMs,
  analysisOf,
  commentIdOf,
  computeMsThisMonth,
  installationIdFor,
  isSuspended,
  repoState,
  savePrediction,
  setAnalysis,
  setCommentId,
  upsertPullRequest,
  withTenant,
  type DbClient,
} from '@ahal/db';
import {
  isRetryable,
  renderCheck,
  renderComment,
  renderFailedCheck,
  renderNowLow,
  renderSupersededCheck,
  type CheckRunRef,
  type GitHubAdapter,
} from '@ahal/github';
import {
  commitCountAt,
  historyAtBaseFromStore,
  historyInputOf,
  loadHistoryState,
} from '@ahal/history';
import { analyzeRepo, type IndexedRepo } from '@ahal/indexer';
import type { Logger } from '@ahal/observability';
import { JOB_PAYLOADS, readLatestHead, type JobPayload, type Redis } from '@ahal/queues';

import type { Mirrors } from '../github/mirror.js';
import { stubProcessor } from './stub.js';

/** Used while the GitHub App pipeline is not configured (no database or App credentials). */
export const processAnalyzePr = stubProcessor('analyze-pr');

export interface AnalyzePrDeps {
  db: DbClient;
  redis: Redis;
  github: GitHubAdapter;
  mirrors: Mirrors;
  /** Link target for "full report" (B7 dashboard); omitted → no link. */
  dashboardUrl?: (repoId: string, prNumber: number) => string | null;
  /** Semantic indexing (SCIP); default on. Off for tests and over-budget repositories. */
  scip?: boolean;
  /** Base indexes kept in this process (same base, next push: no re-index). */
  baseCacheSize?: number;
  now?: () => Date;
}

export type AnalyzePrResult =
  | {
      status: 'completed' | 'partial' | 'over_budget';
      predictionId: string;
      score: number;
      newPrediction: boolean;
      comment: 'created_or_updated' | 'now_low' | 'none';
      /** Webhook receipt → check completed. */
      latencyMs: number;
      timings: Record<string, number>;
    }
  | { status: 'superseded' | 'skipped'; reason: string }
  | { status: 'failed'; error: string };

/** A prediction ID until the report's inputHash is known (contract-shaped; replaced before anything is stored). */
const PENDING_ID = 'pred_0000000000';

/** Keeps the most recently used `size` entries. */
class Lru<V> {
  private readonly map = new Map<string, V>();
  constructor(private readonly size: number) {}
  get(key: string): V | undefined {
    const v = this.map.get(key);
    if (v !== undefined) {
      this.map.delete(key);
      this.map.set(key, v);
    }
    return v;
  }
  set(key: string, value: V) {
    this.map.delete(key);
    this.map.set(key, value);
    while (this.map.size > this.size) this.map.delete(this.map.keys().next().value!);
  }
}

const sha256Hex = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');

/** Same PR, same inputs → same ID: re-analysing an unchanged head is an idempotent insert. */
export const predictionIdFor = (prId: string, inputHash: string) =>
  predictionIdOf(sha256Hex(`${prId}\0${inputHash}`));

/** `partial` when part of the code could not be analysed; `over_budget` when the monthly budget was spent. */
export function statusOf(
  report: Pick<PredictionReport, 'warnings' | 'unresolved'>,
  overBudget: boolean,
  semanticFailed: boolean,
): PredictionReport['status'] {
  if (overBudget) return 'over_budget';
  if (semanticFailed) return 'partial';
  if (report.unresolved.byReason.parse_timeout > 0) return 'partial';
  if (report.warnings.some((w) => w.code === 'parse_timeout' || w.code === 'high_unresolved'))
    return 'partial';
  return 'completed';
}

/** Below this many commits before the base, scoring is structural only (Contract.md tiers; kickoff §B6). */
export const LOW_HISTORY_COMMITS = 500;

const LOW_HISTORY_WARNING: PredictionWarning = {
  code: 'low_history',
  message:
    'This repository has little history (< 500 commits before the base): structural-only scoring, the history term is 0',
};

const OVER_BUDGET_WARNING: PredictionWarning = {
  code: 'over_budget',
  message:
    "This repository's monthly analysis budget is spent: structural analysis only until it resets",
};

/** An error note safe to show on GitHub: no paths, tokens or stack. */
const publicNote = (e: unknown) =>
  e instanceof Error && e.name === 'GitHubApiError'
    ? 'GitHub API error'
    : 'internal error while analysing this push';

export const analyzePrProcessor = (deps: AnalyzePrDeps) => (logger: Logger) => {
  const baseCache = new Lru<IndexedRepo>(deps.baseCacheSize ?? 4);
  const now = deps.now ?? (() => new Date());
  const scipEnabled = deps.scip ?? true;

  return async (job: Job<JobPayload<'analyze-pr'>>): Promise<AnalyzePrResult> => {
    const data = JOB_PAYLOADS['analyze-pr'].parse(job.data);
    const { repoId, prNumber, headSha, installationId } = data;
    const prId = pullRequestIdOf(data.repo.githubRepoId, prNumber);
    const log = logger.child({ queue: 'analyze-pr', jobId: job.id, repoId, prNumber, headSha });
    const [owner = '', name = ''] = data.repo.fullName.split('/');
    const { db, github } = deps;

    const isLatest = async () => {
      const latest = await readLatestHead(deps.redis, repoId, prNumber);
      return latest === null || latest.sha === headSha;
    };

    const tenant = await installationIdFor(db, installationId);
    // An event before installation.created was processed: BullMQ retries with backoff.
    if (!tenant) throw new Error(`installation ${installationId} is not registered yet`);
    if (await isSuspended(db, installationId))
      return { status: 'skipped', reason: 'installation suspended' };
    const state = await withTenant(db, tenant, (tx) => repoState(tx, repoId));
    if (!state) throw new Error(`repository ${repoId} is not registered yet`);
    if (state.disabled) return { status: 'skipped', reason: 'repository removed from the App' };

    const markSuperseded = () =>
      withTenant(db, tenant, (tx) => setAnalysis(tx, { prId, headSha, status: 'superseded' }));
    if (!(await isLatest())) {
      await withTenant(db, tenant, (tx) =>
        upsertPullRequest(tx, { id: prId, repoId, number: prNumber, headSha }),
      );
      await markSuperseded();
      log.info('superseded before start');
      return { status: 'superseded', reason: 'a newer head was pushed' };
    }

    // A retry reuses the check run its first attempt created.
    const previous = await withTenant(db, tenant, async (tx) => {
      await upsertPullRequest(tx, { id: prId, repoId, number: prNumber, headSha });
      const a = await analysisOf(tx, prId, headSha);
      await setAnalysis(tx, { prId, headSha, status: 'running' });
      return a;
    });
    let check: CheckRunRef & { url: string | null };
    if (previous?.checkRunId && job.attemptsMade > 0) {
      check = {
        installationId,
        owner,
        repo: name,
        checkRunId: previous.checkRunId,
        url: null,
      };
    } else {
      const created = await github.createCheckRun({ installationId, owner, repo: name, headSha });
      check = created;
      await withTenant(db, tenant, (tx) =>
        setAnalysis(tx, { prId, headSha, status: 'running', checkRunId: created.checkRunId }),
      );
    }

    const supersede = async (stage: string): Promise<AnalyzePrResult> => {
      await markSuperseded();
      await github.completeCheckRun(check, renderSupersededCheck());
      log.info({ stage }, 'superseded by a newer head');
      return { status: 'superseded', reason: `a newer head was pushed (${stage})` };
    };

    const started = performance.now();
    let stage = 'fetch';
    try {
      const path = await deps.mirrors.sync(
        { repoId, installationId, fullName: data.repo.fullName },
        { pr: prNumber, need: [headSha, data.baseSha] },
      );
      const fetchMs = performance.now() - started;
      stage = 'analysis';
      if (!(await isLatest())) return await supersede('fetch');
      // The diff base: what the PR branched from (GitHub's three-dot diff).
      const base = await deps.mirrors.mergeBase(path, data.baseSha, headSha);

      const at = now();
      const spentMs = await withTenant(db, tenant, (tx) => computeMsThisMonth(tx, repoId, at));
      const overBudget = spentMs >= state.settings.computeMinutesPerMonth * 60_000;
      const scip = scipEnabled && !overBudget;
      const cacheKey = `${repoId}@${base}@${scip ? 'scip' : 'structural'}`;

      // Tier at the base (hard rule 5: commits strictly before it). Under 500, no history is used at all.
      const baseTime = await deps.mirrors.commitTime(path, base);
      const mined = await withTenant(db, tenant, async (tx) =>
        (await loadHistoryState(tx, repoId))
          ? commitCountAt(tx, repoId, { sha: base, timestamp: baseTime })
          : null,
      );
      const lowHistory = mined !== null && mined < LOW_HISTORY_COMMITS;
      const warnings = [
        ...(lowHistory ? [LOW_HISTORY_WARNING] : []),
        ...(overBudget ? [OVER_BUDGET_WARNING] : []),
      ];

      const cachedBase = baseCache.get(cacheKey);
      const result = await analyzeRepo({
        repo: path,
        base,
        head: headSha,
        scip,
        ...(cachedBase ? { baseIndexed: cachedBase } : {}),
        report: {
          repoFullName: data.repo.fullName,
          prNumber,
          // Hard rule 5: history strictly before the base commit, from the B3 store. None before the first backfill
          // (tier low_history) or under 500 commits (structural only).
          history: ({ baseSha, changedFiles }) =>
            mined === null || lowHistory
              ? Promise.resolve(null)
              : withTenant(db, tenant, async (tx) => {
                  const h = await historyAtBaseFromStore(
                    tx,
                    repoId,
                    { sha: baseSha, timestamp: baseTime },
                    changedFiles,
                  );
                  return {
                    history: historyInputOf(h, changedFiles),
                    commitCount: h.view.commitCount,
                  };
                }),
          meta: {
            id: PENDING_ID,
            repoId,
            prId,
            checkRunUrl: check.url,
            createdAt: at.toISOString(),
            ...(warnings.length ? { warnings } : {}),
          },
        },
      });
      baseCache.set(cacheKey, result.baseIndexed);
      const built = result.report!;
      const id = predictionIdFor(prId, built.inputHash);
      // SCIP ran on the base but failed: the graph is structural only.
      const semanticFailed = scip && result.stats.base.scipRan && !result.stats.base.scipOk;
      const report: PredictionReport = {
        ...built.report,
        id,
        status: statusOf(built.report, overBudget, semanticFailed),
      };
      const graph = { ...built.graph, predictionId: id };
      const analyzeMs = Math.round(performance.now() - started);
      const timings = {
        fetchMs: Math.round(fetchMs),
        // 0 when the base index came from this process's cache.
        baseIndexMs: cachedBase ? 0 : Math.round(result.timings.baseIndex.totalMs),
        headIndexMs: Math.round(result.timings.headIndex.totalMs),
        impactMs: Math.round(result.timings.impactMs),
        reportMs: Math.round(result.timings.reportMs),
        totalMs: analyzeMs,
      };

      const newPrediction = await withTenant(db, tenant, async (tx) => {
        await addComputeMs(tx, repoId, analyzeMs, at);
        return savePrediction(tx, { report, graph, timings });
      });

      if (!(await isLatest())) return await supersede('analysis');
      const dashboardUrl = deps.dashboardUrl?.(repoId, prNumber) ?? null;
      await github.completeCheckRun(
        check,
        renderCheck(report, { mode: state.settings.mode, dashboardUrl }),
      );
      const latencyMs = Date.now() - data.receivedAt;

      // One comment per PR, edited in place. Below the threshold: no comment, but an earlier one is updated.
      let comment: 'created_or_updated' | 'now_low' | 'none' = 'none';
      const commentId = await withTenant(db, tenant, (tx) => commentIdOf(tx, prId));
      const above = report.risk.score >= state.settings.commentThreshold;
      if ((above || commentId !== null) && (await isLatest())) {
        const posted = await github.upsertComment({
          installationId,
          owner,
          repo: name,
          prNumber,
          body: above ? renderComment(report, { dashboardUrl }) : renderNowLow(report),
          commentId,
          createIfMissing: above,
        });
        if (posted) {
          comment = above ? 'created_or_updated' : 'now_low';
          if (posted.commentId !== commentId)
            await withTenant(db, tenant, (tx) => setCommentId(tx, prId, posted.commentId));
        }
      }

      log.info(
        {
          predictionId: id,
          score: report.risk.score,
          status: report.status,
          newPrediction,
          comment,
          latencyMs,
          ...timings,
        },
        'analysis completed',
      );
      return {
        status: report.status,
        predictionId: id,
        score: report.risk.score,
        newPrediction,
        comment,
        latencyMs,
        timings,
      };
    } catch (e) {
      const attempts = job.opts.attempts ?? 1;
      // A GitHub 5xx / rate limit or a failed fetch is retried (BullMQ backoff; the same check run is reused).
      if ((isRetryable(e) || stage === 'fetch') && job.attemptsMade + 1 < attempts) throw e;
      const error = e instanceof Error ? e.message : String(e);
      log.error({ err: error }, 'analysis failed');
      await withTenant(db, tenant, (tx) =>
        setAnalysis(tx, { prId, headSha, status: 'failed', error: error.slice(0, 500) }),
      );
      if (await isLatest())
        await github
          .completeCheckRun(check, renderFailedCheck(publicNote(e)))
          .catch((err: unknown) =>
            log.error(
              { err: err instanceof Error ? err.message : String(err) },
              'check update failed',
            ),
          );
      return { status: 'failed', error: publicNote(e) };
    }
  };
};
