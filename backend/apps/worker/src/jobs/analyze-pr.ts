// 'analyze-pr' processor (B6, ADR 0016): one PR head → one prediction → one check run and at most one PR comment.
//
// Supersede (FR-02): before every GitHub write the job re-reads the PR's latest head (set by the webhook). Once a newer
// head exists, this job writes no report anywhere: a check it already created is closed as `skipped`, and the comment
// is never touched. Never fail the customer's build: the check is `neutral` (or `action_required` in `required_high`
// mode for High risk), and an internal error completes it `neutral` with a short note.
import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

import type { Job } from 'bullmq';

import {
  predictionIdOf,
  pullRequestIdOf,
  type PredictionReport,
  type PredictionWarning,
} from '@ahal/contracts';
import {
  addComputeMs,
  activeWeights,
  analysisOf,
  commentIdOf,
  forgetCommentId,
  computeMsThisMonth,
  addLlmTokens,
  llmTokensThisMonth,
  installationIdFor,
  isSuspended,
  loadSnapshot,
  repoState,
  savePrediction,
  saveSnapshot,
  setAnalysis,
  setCheckConclusion,
  setCommentId,
  storedSnapshotInfo,
  testFileDurations,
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
  type CheckOutput,
  type CheckRunRef,
  type GitHubAdapter,
} from '@ahal/github';
import {
  commitCountAt,
  historyAtBaseFromStore,
  historyInputOf,
  loadHistoryState,
} from '@ahal/history';
import { analyzeRepo, listFiles, storedBaseIndex, type IndexedRepo } from '@ahal/indexer';
import { createLlmGate, summaryRequest, verifySummaryAgainstGraph, type LlmGate } from '@ahal/llm';
import type { Logger, WorkerMetrics } from '@ahal/observability';
import {
  JOB_PAYLOADS,
  readLatestHead,
  type JobPayload,
  type LatestHead,
  type Redis,
} from '@ahal/queues';

import { cachedWeightsResolver, type WeightsResolver } from '../calibration/weights.js';
import type { Mirrors } from '../github/mirror.js';
import { coverageAtBase } from './coverage.js';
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
  /** Stage timings, check latency, UNRESOLVED counts and budget hits (B9). */
  metrics?: WorkerMetrics;
  /**
   * Wall-clock budget of one analysis from job start (B9, default 8 min). SCIP gets what is left of it minus a
   * reserve for the rest; an analysis that cannot start before it ends completes its check `neutral` and fails.
   * Read per job (an operator or a test may change it).
   */
  deadlineMs?: number;
  /** Bytes of head source read per analysis (B9, default 100 MB); files past it give a `parse_timeout` warning. */
  maxSourceBytes?: number;
  /**
   * The LLM gate (B9). Default: no provider, so every opted-in repository gets `disabled` and no summary. B10:
   * main.ts passes the Groq gate when configured; each call is verified against this analysis's report and graph
   * (verifySummaryAgainstGraph). The report ships whatever the gate decides.
   */
  llm?: LlmGate;
  /**
   * Published risk weights for a repository (B10): default the cached `calibration_runs` lookup. Null → the hand-set
   * v0 weights. A lookup error fails the job (retried): scoring with other weights than published would be a guess.
   */
  weights?: WeightsResolver;
}

/** No provider configured: the gate answers `disabled`, and nothing is ever sent. */
const NO_LLM: LlmGate = createLlmGate({ provider: null });

export const DEFAULT_ANALYSIS_DEADLINE_MS = 8 * 60_000;
export const DEFAULT_MAX_SOURCE_BYTES = 100_000_000;

/** The analysis ran out of its wall-clock budget (B9): checked before and between its stages. Not retried. */
export class AnalysisDeadlineError extends Error {
  override readonly name = 'AnalysisDeadlineError';
  constructor(readonly stage: string) {
    super(`analysis deadline reached during ${stage}`);
  }
}

export type AnalyzePrResult =
  | {
      status: 'completed' | 'partial' | 'over_budget';
      predictionId: string;
      score: number;
      newPrediction: boolean;
      comment: 'created_or_updated' | 'now_low' | 'none' | 'failed';
      /** Webhook receipt → check completed. */
      latencyMs: number;
      timings: Record<string, number>;
      /** Where the base index came from. */
      baseSource: 'cache' | 'store' | 'indexed';
    }
  | { status: 'superseded' | 'skipped'; reason: string }
  | { status: 'failed'; error: string };

/** `fetchMs` → stage `fetch`, `baseIndexMs` → `base_index`, … (`ahal_analysis_stage_seconds`). */
const stageOf = (key: string) =>
  key.replace(/Ms$/, '').replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);

function observeAnalysis(
  metrics: WorkerMetrics | undefined,
  a: { latencyMs: number; timings: Record<string, number>; unresolved: number },
) {
  if (!metrics) return;
  metrics.checkLatency.observe(Math.max(0, a.latencyMs) / 1000);
  for (const [key, ms] of Object.entries(a.timings))
    metrics.stageSeconds.observe({ stage: stageOf(key) }, ms / 1000);
  metrics.unresolved.observe(a.unresolved);
}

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

/**
 * Whether `headSha` is the PR's current head. The latest-head key decides, except when two heads arrived with the same
 * `updated_at` (ambiguous): then GitHub is asked, and a closed PR has no current head.
 */
export async function isCurrentHead(
  latest: LatestHead | null,
  headSha: string,
  pullRequest: () => Promise<{ headSha: string; open: boolean }>,
): Promise<boolean> {
  if (latest === null) return true;
  if (!latest.ambiguous) return latest.sha === headSha;
  const pr = await pullRequest();
  return pr.open && pr.headSha === headSha;
}

/**
 * Runs `fn` holding a per-key Redis lock (SET NX PX with a random token, released only by its holder). Used so two
 * jobs of one PR (a push and a re-run) cannot both create the PR's comment.
 */
export async function withRedisLock<T>(
  redis: Redis,
  key: string,
  fn: () => Promise<T>,
  options: { ttlMs?: number; waitMs?: number } = {},
): Promise<T> {
  const ttlMs = options.ttlMs ?? 60_000;
  const deadline = Date.now() + (options.waitMs ?? 60_000);
  const token = randomUUID();
  while ((await redis.set(key, token, 'PX', ttlMs, 'NX')) !== 'OK') {
    if (Date.now() > deadline) throw new Error(`lock ${key} not acquired`);
    await sleep(100);
  }
  try {
    return await fn();
  } finally {
    await redis.eval(
      "if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end return 0",
      1,
      key,
      token,
    );
  }
}

/** An error note safe to show on GitHub: no paths, tokens or stack. */
const publicNote = (e: unknown) =>
  e instanceof AnalysisDeadlineError
    ? 'the analysis ran out of time for this push'
    : e instanceof Error && e.name === 'GitHubApiError'
      ? 'GitHub API error'
      : 'internal error while analysing this push';

export const analyzePrProcessor = (deps: AnalyzePrDeps) => (logger: Logger) => {
  const baseCache = new Lru<IndexedRepo>(deps.baseCacheSize ?? 4);
  const now = deps.now ?? (() => new Date());
  const scipEnabled = deps.scip ?? true;
  const defaultWeights = cachedWeightsResolver((name) => activeWeights(deps.db, name));

  return async (job: Job<JobPayload<'analyze-pr'>>): Promise<AnalyzePrResult> => {
    const data = JOB_PAYLOADS['analyze-pr'].parse(job.data);
    const { repoId, prNumber, headSha, installationId } = data;
    const prId = pullRequestIdOf(data.repo.githubRepoId, prNumber);
    const log = logger.child({ queue: 'analyze-pr', jobId: job.id, repoId, prNumber, headSha });
    const [owner = '', name = ''] = data.repo.fullName.split('/');
    const { db, github } = deps;

    const isLatest = async () =>
      isCurrentHead(await readLatestHead(deps.redis, repoId, prNumber), headSha, () =>
        github.pullRequest({ installationId, owner, repo: name, prNumber }),
      );
    const prRecord = {
      id: prId,
      repoId,
      number: prNumber,
      headSha,
      updatedAt: data.prUpdatedAt ?? null,
      ...(data.prMeta ? { meta: data.prMeta } : {}),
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
      await withTenant(db, tenant, (tx) => upsertPullRequest(tx, prRecord));
      await markSuperseded();
      log.info('superseded before start');
      return { status: 'superseded', reason: 'a newer head was pushed' };
    }

    const previous = await withTenant(db, tenant, async (tx) => {
      await upsertPullRequest(tx, prRecord);
      const a = await analysisOf(tx, prId, headSha);
      await setAnalysis(tx, { prId, headSha, status: 'running' });
      return a;
    });

    // The check run, once created; it is never left in_progress (see the catch block).
    let check: (CheckRunRef & { url: string | null }) | null = null;
    let checkDone = false;
    const complete = async (output: CheckOutput) => {
      await github.completeCheckRun(check!, output);
      checkDone = true;
      await withTenant(db, tenant, (tx) =>
        setCheckConclusion(tx, {
          prId,
          headSha,
          checkRunId: check!.checkRunId,
          conclusion: output.conclusion,
        }),
      );
    };

    const supersede = async (stage: string): Promise<AnalyzePrResult> => {
      await markSuperseded();
      await complete(renderSupersededCheck());
      log.info({ stage }, 'superseded by a newer head');
      return { status: 'superseded', reason: `a newer head was pushed (${stage})` };
    };

    const started = performance.now();
    const deadlineMs = deps.deadlineMs ?? DEFAULT_ANALYSIS_DEADLINE_MS;
    const remainingMs = () => started + deadlineMs - performance.now();
    let stage = 'check';
    try {
      // A retry of this job, or a stalled job's restart, reuses the check run this job created.
      if (previous?.checkRunId && previous.jobId === job.id) {
        check = {
          installationId,
          owner,
          repo: name,
          checkRunId: previous.checkRunId,
          url: null,
        };
      } else {
        const created = await github.createCheckRun({
          installationId,
          owner,
          repo: name,
          headSha,
        });
        check = created;
        await withTenant(db, tenant, (tx) =>
          setAnalysis(tx, {
            prId,
            headSha,
            status: 'running',
            checkRun: { id: created.checkRunId, jobId: job.id ?? '' },
          }),
        );
      }

      stage = 'fetch';
      const path = await deps.mirrors.sync(
        { repoId, installationId, fullName: data.repo.fullName },
        { pr: prNumber, need: [headSha, data.baseSha] },
      );
      const fetchMs = performance.now() - started;
      stage = 'analysis';
      if (!(await isLatest())) return await supersede('fetch');
      if (remainingMs() <= 0) throw new AnalysisDeadlineError('fetch');
      // The diff base: what the PR branched from (GitHub's three-dot diff).
      const base = await deps.mirrors.mergeBase(path, data.baseSha, headSha);

      const at = now();
      const spentMs = await withTenant(db, tenant, (tx) => computeMsThisMonth(tx, repoId, at));
      const overBudget = spentMs >= state.settings.computeMinutesPerMonth * 60_000;
      if (overBudget) deps.metrics?.budgetExceeded.inc({ kind: 'compute' });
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

      // The base index: this process's cache, else the stored snapshot (built the same way: semantic or not), else
      // indexed now and stored after the check and comment are written (B6: "ensure a base snapshot exists").
      let baseSource: 'cache' | 'store' | 'indexed' = 'indexed';
      let cachedBase = baseCache.get(cacheKey);
      let baseLoadMs = 0;
      if (cachedBase) baseSource = 'cache';
      else {
        const t0 = performance.now();
        const stored = await withTenant(db, tenant, async (tx) => {
          const info = await storedSnapshotInfo(tx, repoId, base);
          return info?.semantic === scip ? loadSnapshot(tx, repoId, base) : null;
        });
        if (stored) {
          cachedBase = storedBaseIndex({
            snapshot: stored,
            files: await listFiles(path, base),
            semantic: scip,
          });
          baseSource = 'store';
          baseLoadMs = Math.round(performance.now() - t0);
        }
      }
      if (remainingMs() <= 0) throw new AnalysisDeadlineError('base load');
      const weights = await (deps.weights ?? defaultWeights)(data.repo.fullName);
      const result = await analyzeRepo({
        repo: path,
        base,
        head: headSha,
        scip,
        // SCIP stops in time for the head index and the report: a timed-out SCIP is a partial (structural) analysis.
        scipTimeoutMs: Math.max(
          1_000,
          Math.floor(remainingMs() - Math.min(60_000, deadlineMs / 4)),
        ),
        maxSourceBytes: deps.maxSourceBytes ?? DEFAULT_MAX_SOURCE_BYTES,
        // The deadline between stages too (B9 review): an over-time head index or history read stops the analysis.
        checkpoint: (stage) => {
          if (remainingMs() <= 0) throw new AnalysisDeadlineError(stage);
        },
        ...(cachedBase ? { baseIndexed: cachedBase } : {}),
        report: {
          repoFullName: data.repo.fullName,
          prNumber,
          ...(weights ? { weights } : {}),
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
          // Hard rule 5: CI durations only from default-branch runs that completed before the base commit (B8).
          durations: () =>
            withTenant(db, tenant, (tx) =>
              testFileDurations(tx, repoId, new Date(baseTime * 1000)),
            ),
          // B11, hard rule 5: the coverage upload nearest the base among the base and its ancestors.
          coverage: ({ baseSha, files }) =>
            coverageAtBase(db, tenant, repoId, {
              files,
              ancestors: (limit) => deps.mirrors.ancestors(path, baseSha, limit),
              commitTime: (sha) => deps.mirrors.commitTime(path, sha),
              baseTime,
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
      let report: PredictionReport = {
        ...built.report,
        id,
        status: statusOf(built.report, overBudget, semanticFailed),
      };
      // LLM summary through the gate (B9): only for repositories that opted in, never over the compute budget
      // (structural only), and never at the cost of the report: the gate does not throw.
      let llmTokens = 0;
      if (state.settings.llmSummary && !overBudget) {
        const verifyGraph = { ...built.graph, predictionId: id };
        const decision = await (deps.llm ?? NO_LLM).summarize(
          summaryRequest(report),
          {
            enabled: true,
            tokensPerMonth: state.settings.llmTokensPerMonth,
            tokensThisMonth: await withTenant(db, tenant, (tx) =>
              llmTokensThisMonth(tx, repoId, at),
            ),
          },
          // Hard rule 3: every sentence is checked against this report and its graph, or dropped.
          (draft) => {
            const verified = verifySummaryAgainstGraph(draft, report, verifyGraph);
            // Reasons only: the sentences are model output shaped by PR content, so they stay out of the logs.
            for (const d of verified.dropped) deps.metrics?.llmGuardrail.inc({ reason: d.kind });
            if (verified.dropped.length > 0)
              log.info(
                {
                  dropped: verified.dropped.length,
                  reasons: [...new Set(verified.dropped.map((d) => d.kind))],
                },
                'LLM summary sentences dropped by the guardrails',
              );
            return verified.summary;
          },
        );
        deps.metrics?.llmRequests.inc({ result: decision.result });
        if (decision.result === 'over_budget') deps.metrics?.budgetExceeded.inc({ kind: 'llm' });
        if (decision.result === 'provider_down' || decision.result === 'error')
          log.warn({ llm: decision.result }, 'LLM unavailable: report ships without a summary');
        llmTokens = decision.tokens;
        if (decision.summary) report = { ...report, summary: decision.summary };
      }
      const graph = { ...built.graph, predictionId: id };
      const analyzeMs = Math.round(performance.now() - started);
      const timings = {
        fetchMs: Math.round(fetchMs),
        // 0 when the base index came from this process's cache or the stored snapshot (baseLoadMs).
        baseIndexMs: cachedBase ? 0 : Math.round(result.timings.baseIndex.totalMs),
        baseLoadMs,
        headIndexMs: Math.round(result.timings.headIndex.totalMs),
        impactMs: Math.round(result.timings.impactMs),
        reportMs: Math.round(result.timings.reportMs),
        totalMs: analyzeMs,
      };

      const newPrediction = await withTenant(db, tenant, async (tx) => {
        await addComputeMs(tx, repoId, analyzeMs, at);
        if (llmTokens > 0) await addLlmTokens(tx, repoId, llmTokens, at);
        return savePrediction(tx, { installationId: tenant, report, graph, timings });
      });

      if (!(await isLatest())) return await supersede('analysis');
      const dashboardUrl = deps.dashboardUrl?.(repoId, prNumber) ?? null;
      stage = 'check';
      const publishStarted = performance.now();
      await complete(renderCheck(report, { mode: state.settings.mode, dashboardUrl }));
      const latencyMs = Date.now() - data.receivedAt;
      observeAnalysis(deps.metrics, {
        latencyMs,
        timings: { ...timings, publishMs: Math.round(performance.now() - publishStarted) },
        unresolved: report.unresolved.count,
      });

      // One comment per PR, edited in place. Below the threshold none is created, but an earlier one (found by its
      // stored ID or by the App's marker) is replaced by a short note. A per-PR lock keeps a push and a re-run of the
      // same PR from both creating one. The analysis is complete at this point: a comment failure is retried while
      // attempts remain (the check is reused), otherwise logged.
      stage = 'comment';
      let comment: 'created_or_updated' | 'now_low' | 'none' | 'failed' = 'none';
      const above = report.risk.score >= state.settings.commentThreshold;
      try {
        comment = await withRedisLock(deps.redis, `ahal:lock:comment:${prId}`, async () => {
          if (!(await isLatest())) return 'none';
          const commentId = await withTenant(db, tenant, (tx) => commentIdOf(tx, prId));
          const upsert = (stored: number | null, createIfMissing: boolean) =>
            github.upsertComment({
              installationId,
              owner,
              repo: name,
              prNumber,
              body: above ? renderComment(report, { dashboardUrl }) : renderNowLow(report),
              commentId: stored,
              createIfMissing,
            });
          let posted = await upsert(commentId, above && commentId === null);
          if (!posted && commentId !== null) {
            // Deleted on GitHub. Forgotten before a new one is tried, so E10 never links to it if that fails.
            await withTenant(db, tenant, (tx) => forgetCommentId(tx, prId, commentId));
            if (above) posted = await upsert(null, true);
          }
          if (!posted) return 'none';
          const { commentId: current } = posted;
          if (current !== commentId)
            await withTenant(db, tenant, (tx) => setCommentId(tx, prId, current));
          return above ? 'created_or_updated' : 'now_low';
        });
      } catch (e) {
        if (isRetryable(e) && job.attemptsMade + 1 < (job.opts.attempts ?? 1)) throw e;
        comment = 'failed';
        log.error({ err: e instanceof Error ? e.message : String(e) }, 'comment update failed');
      }

      // Store a freshly built base for later pushes and other workers. Off the latency path; a failure (or another
      // job storing the same base first) is logged, not fatal.
      if (baseSource === 'indexed') {
        const semantic = scip && result.stats.base.scipRan && result.stats.base.scipOk;
        await withTenant(db, tenant, async (tx) => {
          if (await storedSnapshotInfo(tx, repoId, base)) return;
          await saveSnapshot(tx, { repoId, snapshot: result.baseIndexed.snapshot, semantic });
        }).catch((e: unknown) =>
          log.warn({ err: e instanceof Error ? e.message : String(e) }, 'base snapshot not stored'),
        );
      }

      log.info(
        {
          predictionId: id,
          score: report.risk.score,
          status: report.status,
          newPrediction,
          comment,
          latencyMs,
          baseSource,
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
        baseSource,
      };
    } catch (e) {
      const attempts = job.opts.attempts ?? 1;
      // A GitHub 5xx / rate limit or a failed fetch is retried (BullMQ backoff; this job's check run is reused).
      if ((isRetryable(e) || stage === 'fetch') && job.attemptsMade + 1 < attempts) throw e;
      const error = e instanceof Error ? e.message : String(e);
      log.error({ err: error, stage }, 'analysis failed');
      // The check first, on its own: a check left in_progress would sit on the commit for good. A head that is no
      // longer current gets `skipped`, never a failure report.
      if (check && !checkDone) {
        try {
          const current = await isLatest().catch(() => true);
          await github.completeCheckRun(
            check,
            current ? renderFailedCheck(publicNote(e)) : renderSupersededCheck(),
          );
        } catch (err) {
          log.error(
            { err: err instanceof Error ? err.message : String(err) },
            'check update failed',
          );
        }
      }
      await withTenant(db, tenant, (tx) =>
        setAnalysis(tx, { prId, headSha, status: 'failed', error: error.slice(0, 500) }),
      ).catch((err: unknown) =>
        log.error(
          { err: err instanceof Error ? err.message : String(err) },
          'analysis row update failed',
        ),
      );
      return { status: 'failed', error: publicNote(e) };
    }
  };
};
