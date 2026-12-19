// analyzeRepo: `ahal analyze` as a library call — two worktrees, the base index, the head refresh, the impact and
// (B4) the prediction report.
// The repository is only read (apart from temporary git worktrees, removed afterwards); its code runs only when `install` is set (see IndexOptions.install).
import { join } from 'node:path';

import type { PredictionStatus, PredictionWarning, RepoTier } from '@ahal/contracts';
import type { GraphSnapshot } from '@ahal/core-graph';
import {
  changedSets,
  computeImpact,
  parseUnifiedDiff,
  type DiffFile,
  type ImpactResult,
} from '@ahal/core-impact';
import {
  buildPredictionReport,
  repoStats,
  V0_HANDSET,
  type BuildReportOutput,
  type CoverageEntry,
  type HistoryInput,
  type RiskWeights,
} from '@ahal/core-risk';

import { addWorktree, diffU0, git, removeWorktree } from './git.js';
import {
  indexChanged,
  indexRepo,
  type IndexedRepo,
  type IndexOptions,
  type IndexStats,
  type IndexTimings,
} from './index-repo.js';
import { withJobDir } from './job-dir.js';
import {
  localPredictionIds,
  COVERAGE_STALE_WARNING,
  NO_HISTORY_WARNING,
  matchDurations,
  readTestConfig,
  reportContext,
  tierOf,
} from './report.js';

export interface AnalyzeRepoOptions extends Pick<
  IndexOptions,
  'install' | 'scip' | 'parser' | 'parseConfig' | 'scipTimeoutMs' | 'maxSourceBytes'
> {
  /** Path of a local git repository (any checkout; it is not modified). */
  repo: string;
  /** Any revision `git rev-parse` accepts. */
  base: string;
  head: string;
  maxDepth?: number;
  /** Build the B4 prediction report too. */
  report?: ReportOptions;
  /**
   * The base commit already indexed (a worker's cache of `result.baseIndexed`): the base worktree and index are
   * skipped. Must be the index of the resolved base commit.
   */
  baseIndexed?: IndexedRepo;
  /**
   * Called between stages (after the base index, the diff, the head index, impact and history) with the stage just
   * done; throws to stop the analysis (B9: the job's wall-clock deadline). Parsing itself is bounded by
   * `maxSourceBytes`, SCIP by `scipTimeoutMs`.
   */
  checkpoint?: (stage: string) => void;
}

export interface ReportOptions {
  /** `owner/name`, for blob URLs and local prediction IDs. */
  repoFullName: string;
  /**
   * History at the base commit (B3 `historyView` over the changed files). Hard rule 5: the implementation must read
   * with `asOf` = the base commit (strictly earlier history only); `analyzeRepo` cannot check this because the
   * returned view carries no timestamps. Absent or returning null → the history term is 0 and the report carries a
   * warning.
   */
  history?: (input: {
    baseSha: string;
    changedFiles: readonly string[];
  }) => Promise<{ history: HistoryInput; commitCount: number } | null>;
  /**
   * Median CI duration (ms) per test file from default-branch runs completed before the base commit (B8). Hard rule 5:
   * the implementation reads only runs that predate the base. Keys are paths as the CI reports named them; they are
   * matched to the head's test files (`matchDurations`). Absent or null → `estMinutesSaved` is null.
   */
  durations?: (input: { baseSha: string }) => Promise<ReadonlyMap<string, number> | null>;
  /**
   * Per-test line coverage uploaded by the coverage-recorder Action (B11), for these old-side source files (the ones
   * whose lines the diff modified or removed). Hard rule 5: the implementation only uses an upload whose commit is
   * the base commit or one of its ancestors. `stale` (that commit is much older than the base) adds the
   * `coverage_stale` warning. Absent or null → selection by static reach only.
   */
  coverage?: (input: {
    baseSha: string;
    files: readonly string[];
  }) => Promise<{ entries: readonly CoverageEntry[]; stale: boolean } | null>;
  /** Overrides the tier derived from the history's commit count (`low_history` without history). */
  tier?: RepoTier;
  weights?: RiskWeights;
  prNumber?: number;
  graphLimit?: number;
  /**
   * Identities, status, links and extra warnings of a GitHub App prediction (B6). Defaults: local identities
   * (`localPredictionIds`), `completed`, no links, the time now. Only `warnings` change the report's `inputHash`.
   */
  meta?: {
    id?: string;
    repoId?: string;
    prId?: string;
    status?: PredictionStatus;
    checkRunUrl?: string | null;
    commentUrl?: string | null;
    createdAt?: string;
    warnings?: readonly PredictionWarning[];
  };
}

export interface AnalyzeStageTimings {
  resolveMs: number;
  checkoutMs: number;
  baseIndex: IndexTimings;
  diffMs: number;
  headIndex: IndexTimings;
  impactMs: number;
  reportMs: number;
  totalMs: number;
}

export interface AnalyzeRepoResult {
  baseSha: string;
  headSha: string;
  impact: ImpactResult;
  diff: DiffFile[];
  /** Present when `options.report` was given. */
  report: BuildReportOutput | null;
  /** Every file of the base checkout (the backtest's directory baseline ranks them). */
  baseFiles: string[];
  /** The PR-time head graph (the backtest maps mutation-killing tests to mutated symbols through it). */
  headSnapshot: GraphSnapshot;
  /** The base index, reusable as `baseIndexed` for another head on the same base. */
  baseIndexed: IndexedRepo;
  timings: AnalyzeStageTimings;
  stats: { base: IndexStats; head: IndexStats; diffFiles: number };
}

const now = () => performance.now();

const resolveSha = async (repo: string, rev: string): Promise<string> => {
  // `--end-of-options` stops a revision such as `--output=x` from being read as a flag.
  const out = await git(repo, ['rev-parse', '--verify', '--end-of-options', `${rev}^{commit}`]);
  return out.trim();
};

export async function analyzeRepo(options: AnalyzeRepoOptions): Promise<AnalyzeRepoResult> {
  const started = now();
  let t = now();
  const [baseSha, headSha] = [
    await resolveSha(options.repo, options.base),
    await resolveSha(options.repo, options.head),
  ];
  const resolveMs = now() - t;

  return withJobDir(async (dir) => {
    const baseTree = join(dir, 'base');
    const headTree = join(dir, 'head');
    t = now();
    let checkoutMs: number;
    try {
      if (options.baseIndexed && options.baseIndexed.snapshot.commitSha !== baseSha)
        throw new Error('baseIndexed is not the index of the base commit');
      if (!options.baseIndexed) await addWorktree(options.repo, baseTree, baseSha);
      await addWorktree(options.repo, headTree, headSha);
      checkoutMs = now() - t;
      const shared = {
        ...(options.scip === undefined ? {} : { scip: options.scip }),
        ...(options.parser ? { parser: options.parser } : {}),
        ...(options.parseConfig ? { parseConfig: options.parseConfig } : {}),
        ...(options.scipTimeoutMs ? { scipTimeoutMs: options.scipTimeoutMs } : {}),
        ...(options.maxSourceBytes === undefined ? {} : { maxSourceBytes: options.maxSourceBytes }),
      };
      const checkpoint = options.checkpoint ?? (() => undefined);
      const base =
        options.baseIndexed ??
        (await indexRepo(baseTree, {
          ...shared,
          commitSha: baseSha,
          ...(options.install ? { install: true } : {}),
        }));
      checkpoint('base index');

      t = now();
      const diffText = await diffU0(options.repo, baseSha, headSha);
      const diff = parseUnifiedDiff(diffText);
      // A diff with file headers that parses to nothing means the headers were not in the expected shape;
      // an empty blast radius would then be indistinguishable from "nothing changed".
      if (diff.length === 0 && /^diff --git /m.test(diffText))
        throw new Error('the diff has file headers that could not be read');
      const diffMs = now() - t;
      checkpoint('diff');

      const head = await indexChanged(headTree, changedSets(diff), base, {
        ...shared,
        commitSha: headSha,
      });
      checkpoint('head index');

      t = now();
      const impact = computeImpact({
        base: base.snapshot,
        head: head.snapshot,
        diff,
        options: {
          ...(options.maxDepth ? { maxDepth: options.maxDepth } : {}),
          publicEntryFiles: entryFiles(head),
          packageDirs: head.layout.workspacePackages.map((p) => p.dir),
        },
      });
      const impactMs = now() - t;
      checkpoint('impact');

      t = now();
      let report: BuildReportOutput | null = null;
      if (options.report) {
        const r = options.report;
        const changedFiles = [...new Set(diff.flatMap((f) => [f.path, f.oldPath]))].sort();
        const mined = r.history ? await r.history({ baseSha, changedFiles }) : null;
        checkpoint('history');
        const history = mined?.history ?? null;
        const coverageFiles = [
          ...new Set(diff.filter((f) => f.status !== 'added').map((f) => f.oldPath)),
        ].sort();
        const coverage =
          r.coverage && coverageFiles.length
            ? await r.coverage({ baseSha, files: coverageFiles })
            : null;
        const m = r.meta ?? {};
        const local = localPredictionIds(r.repoFullName, baseSha, headSha);
        report = buildPredictionReport(
          {
            meta: {
              id: m.id ?? local.id,
              repoId: m.repoId ?? local.repoId,
              prId: m.prId ?? local.prId,
              prNumber: r.prNumber ?? 1,
              baseSha,
              headSha,
              tier: r.tier ?? (mined ? tierOf(mined.commitCount) : 'low_history'),
              status: m.status ?? 'completed',
              createdAt: m.createdAt ?? new Date().toISOString(),
              durationMs: Math.round(now() - started),
              checkRunUrl: m.checkRunUrl ?? null,
              commentUrl: m.commentUrl ?? null,
              // The caller's warnings first: core keeps the first warning of each code.
              warnings: [
                ...(m.warnings ?? []),
                ...(history ? [] : [NO_HISTORY_WARNING]),
                ...(coverage?.stale ? [COVERAGE_STALE_WARNING] : []),
                ...skippedFilesWarning(head.stats),
              ],
            },
            base: base.snapshot,
            head: head.snapshot,
            diff,
            impact,
            history,
            repoStats: repoStats(base.snapshot),
            weights: r.weights ?? V0_HANDSET,
            tests: await (async () => {
              const config = await readTestConfig(
                headTree,
                head.layout.files,
                head.layout.workspacePackages,
                diff,
              );
              const withCoverage = coverage?.entries.length
                ? { ...config, coverage: coverage.entries }
                : config;
              const stored = r.durations ? await r.durations({ baseSha }) : null;
              if (!stored?.size) return withCoverage;
              const testFiles = [
                ...new Set(head.snapshot.symbols.filter((s) => s.isTest).map((s) => s.file)),
              ];
              return { ...withCoverage, durations: matchDurations(stored, testFiles) };
            })(),
            ...(r.graphLimit ? { graphLimit: r.graphLimit } : {}),
          },
          reportContext(r.repoFullName, headSha),
        );
      }
      const reportMs = now() - t;
      return {
        baseSha,
        headSha,
        impact,
        diff,
        report,
        baseFiles: base.layout.files,
        headSnapshot: head.snapshot,
        baseIndexed: base,
        timings: {
          resolveMs,
          checkoutMs,
          baseIndex: base.timings,
          diffMs,
          headIndex: head.timings,
          impactMs,
          reportMs,
          totalMs: now() - started,
        },
        stats: { base: base.stats, head: head.stats, diffFiles: diff.length },
      };
    } finally {
      await cleanupWorktrees(options.repo, [baseTree, headTree]);
    }
  }, 'ahal-analyze-');
}

/**
 * Source files of the head that were not parsed (over the per-file size cap or the analysis byte budget): their
 * call sites are unknown, so the report says so (hard rule 2) and the analysis is `partial`. Only the head's
 * read counts: it covers the whole head tree, and a cached or stored base must give the same report.
 */
export function skippedFilesWarning(
  stats: Pick<IndexStats, 'tooLarge' | 'overBudget'>,
): PredictionWarning[] {
  const n = stats.tooLarge + stats.overBudget;
  if (n === 0) return [];
  const parts = [
    ...(stats.tooLarge ? [`${stats.tooLarge} over the per-file size limit`] : []),
    ...(stats.overBudget ? [`${stats.overBudget} past the analysis size budget`] : []),
  ];
  return [
    {
      code: 'parse_timeout',
      message: `${n} source file(s) were not analysed (${parts.join(', ')}): their calls are not in the graph`,
    },
  ];
}

const entryFiles = (repo: IndexedRepo): Set<string> =>
  new Set(repo.layout.workspacePackages.flatMap((p) => [...(p.entries ?? [])]));

/** `ahal index`: the full snapshot of one commit of a local repository, built in a throwaway worktree. */
export async function indexCommit(
  repo: string,
  rev: string,
  options: Partial<Omit<IndexOptions, 'commitSha'>> = {},
): Promise<IndexedRepo> {
  const commitSha = await resolveSha(repo, rev);
  return withJobDir(async (dir) => {
    const tree = join(dir, 'tree');
    try {
      await addWorktree(repo, tree, commitSha);
      return await indexRepo(tree, { ...options, commitSha });
    } finally {
      await cleanupWorktrees(repo, [tree]);
    }
  }, 'ahal-index-');
}

/**
 * Removes worktrees and prunes their registrations from the repository's `.git/worktrees`, also when one of them
 * was never created (a failed `worktree add`) or the job directory is already gone.
 */
async function cleanupWorktrees(repo: string, trees: readonly string[]): Promise<void> {
  for (const tree of trees) await removeWorktree(repo, tree).catch(() => undefined);
  await git(repo, ['worktree', 'prune']).catch(() => undefined);
}
