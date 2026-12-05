// analyzeRepo: `ahal analyze` as a library call — two worktrees, the base index, the head refresh, the impact.
// The repository is only read (apart from temporary git worktrees, removed afterwards); its code runs only when `install` is set (see IndexOptions.install).
import { join } from 'node:path';

import {
  changedSets,
  computeImpact,
  parseUnifiedDiff,
  type DiffFile,
  type ImpactResult,
} from '@ahal/core-impact';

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

export interface AnalyzeRepoOptions extends Pick<
  IndexOptions,
  'install' | 'scip' | 'parser' | 'parseConfig' | 'scipTimeoutMs'
> {
  /** Path of a local git repository (any checkout; it is not modified). */
  repo: string;
  /** Any revision `git rev-parse` accepts. */
  base: string;
  head: string;
  maxDepth?: number;
}

export interface AnalyzeStageTimings {
  resolveMs: number;
  checkoutMs: number;
  baseIndex: IndexTimings;
  diffMs: number;
  headIndex: IndexTimings;
  impactMs: number;
  totalMs: number;
}

export interface AnalyzeRepoResult {
  baseSha: string;
  headSha: string;
  impact: ImpactResult;
  diff: DiffFile[];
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
      await addWorktree(options.repo, baseTree, baseSha);
      await addWorktree(options.repo, headTree, headSha);
      checkoutMs = now() - t;
      const shared = {
        ...(options.scip === undefined ? {} : { scip: options.scip }),
        ...(options.parser ? { parser: options.parser } : {}),
        ...(options.parseConfig ? { parseConfig: options.parseConfig } : {}),
        ...(options.scipTimeoutMs ? { scipTimeoutMs: options.scipTimeoutMs } : {}),
      };
      const base = await indexRepo(baseTree, {
        ...shared,
        commitSha: baseSha,
        ...(options.install ? { install: true } : {}),
      });

      t = now();
      const diffText = await diffU0(options.repo, baseSha, headSha);
      const diff = parseUnifiedDiff(diffText);
      // A diff with file headers that parses to nothing means the headers were not in the expected shape;
      // an empty blast radius would then be indistinguishable from "nothing changed".
      if (diff.length === 0 && /^diff --git /m.test(diffText))
        throw new Error('the diff has file headers that could not be read');
      const diffMs = now() - t;

      const head = await indexChanged(headTree, changedSets(diff), base, {
        ...shared,
        commitSha: headSha,
      });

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
      return {
        baseSha,
        headSha,
        impact,
        diff,
        timings: {
          resolveMs,
          checkoutMs,
          baseIndex: base.timings,
          diffMs,
          headIndex: head.timings,
          impactMs,
          totalMs: now() - started,
        },
        stats: { base: base.stats, head: head.stats, diffFiles: diff.length },
      };
    } finally {
      await cleanupWorktrees(options.repo, [baseTree, headTree]);
    }
  }, 'ahal-analyze-');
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
