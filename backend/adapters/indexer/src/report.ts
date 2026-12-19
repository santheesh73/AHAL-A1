// Adapter side of the prediction report (B4): the real context (item IDs, blob URLs, sha256), the test-selection
// configuration read from the head checkout (manifests, package manager, Nx / Turborepo affected projects) and
// prediction identities for local runs.
import { createHash } from 'node:crypto';
import { posix } from 'node:path';

import type { PredictionWarning, RepoTier } from '@ahal/contracts';
import type { DiffFile } from '@ahal/core-impact';
import type { WorkspacePackage } from '@ahal/core-parser';
import {
  manifestFromJson,
  type PackageManifest,
  type ReportContext,
  type TestSelectionConfig,
  type WorkspaceNarrowing,
} from '@ahal/core-risk';

import { contractContext, prefixedId } from './items.js';
import { detectPackageManager, readJson } from './workspace.js';

/** At most this many `package.json` files are read for runner detection (monorepos with thousands are rare). */
export const MAX_MANIFESTS = 2_000;

export const sha256Hash = (text: string): string =>
  `sha256:${createHash('sha256').update(text, 'utf8').digest('hex')}`;

export const reportContext = (repoFullName: string, headSha: string): ReportContext => ({
  ...contractContext(repoFullName, headSha),
  hash: sha256Hash,
});

const dirOf = (path: string) => (posix.dirname(path) === '.' ? '' : posix.dirname(path));
const inDir = (file: string, dir: string) => dir === '' || file.startsWith(`${dir}/`);

/**
 * Projects Turborepo / Nx would consider affected: workspace packages owning a changed file, plus every package that
 * depends on one of them (transitively, through package.json dependencies on workspace package names). A change
 * outside every package (root config, lockfile) affects everything: null = do not narrow.
 */
export function affectedPackageDirs(
  packages: readonly WorkspacePackage[],
  manifests: readonly PackageManifest[],
  diff: readonly DiffFile[],
): string[] | null {
  const dirs = packages.map((p) => p.dir).filter((d) => d !== '');
  const owner = (file: string) =>
    [...dirs].sort((a, b) => b.length - a.length).find((d) => inDir(file, d));
  const affected = new Set<string>();
  for (const f of diff) {
    for (const path of new Set([f.path, f.oldPath])) {
      const dir = owner(path);
      if (dir === undefined) return null;
      affected.add(dir);
    }
  }
  const dirOfName = new Map(packages.filter((p) => p.dir !== '').map((p) => [p.name, p.dir]));
  const depsOf = new Map(
    manifests.map((m) => [
      m.dir,
      m.dependencies.map((n) => dirOfName.get(n)).filter((d) => d !== undefined),
    ]),
  );
  let grew = true;
  while (grew) {
    grew = false;
    for (const d of dirs)
      if (!affected.has(d) && (depsOf.get(d) ?? []).some((dep) => affected.has(dep))) {
        affected.add(d);
        grew = true;
      }
  }
  return [...affected].sort();
}

/** Manifests, package manager and (when `turbo.json` / `nx.json` exists) the affected projects of the head tree. */
export async function readTestConfig(
  root: string,
  files: readonly string[],
  packages: readonly WorkspacePackage[],
  diff: readonly DiffFile[],
): Promise<TestSelectionConfig> {
  const paths = files
    .filter((f) => f === 'package.json' || f.endsWith('/package.json'))
    .slice(0, MAX_MANIFESTS);
  const manifests: PackageManifest[] = [];
  for (const p of paths) {
    const json = await readJson(root, p);
    if (json !== null) manifests.push(manifestFromJson(dirOf(p), json));
  }
  const packageManager = await detectPackageManager(root, files);
  const tool = files.includes('turbo.json') ? 'turborepo' : files.includes('nx.json') ? 'nx' : null;
  let workspace: WorkspaceNarrowing | null = null;
  if (tool) {
    const affectedDirs = affectedPackageDirs(packages, manifests, diff);
    if (affectedDirs) workspace = { tool, affectedDirs };
  }
  return { manifests, packageManager, workspace };
}

/**
 * Assigns CI durations (keyed by the paths reports named) to the head's test files: an exact path, else the one stored
 * path that is a suffix of the test file at a '/' boundary (a runner that reports package-relative paths). A stored
 * path that would fit several test files, or a test file several stored paths fit, is left out: nothing is guessed.
 */
export function matchDurations(
  stored: ReadonlyMap<string, number>,
  testFiles: readonly string[],
): Record<string, number> {
  const out: Record<string, number> = {};
  const fits = new Map<string, string[]>(); // stored path → test files it is a suffix of
  const pending: { file: string; candidates: string[] }[] = [];
  for (const file of [...testFiles].sort()) {
    const exact = stored.get(file);
    if (exact !== undefined) {
      out[file] = exact;
      // The stored path is this file's: it cannot also stand for another file by suffix.
      fits.set(file, [...(fits.get(file) ?? []), file]);
      continue;
    }
    const candidates: string[] = [];
    for (const p of stored.keys())
      if (file.endsWith(`/${p}`)) {
        candidates.push(p);
        fits.set(p, [...(fits.get(p) ?? []), file]);
      }
    pending.push({ file, candidates });
  }
  for (const { file, candidates } of pending)
    if (candidates.length === 1 && fits.get(candidates[0]!)!.length === 1)
      out[file] = stored.get(candidates[0]!)!;
  return out;
}

/** Repository tier from the mined commit count (Contract.md: ≥ 2,000 full, 500–2,000 standard, < 500 low). */
export const tierOf = (commitCount: number): RepoTier =>
  commitCount >= 2_000 ? 'full' : commitCount >= 500 ? 'standard' : 'low_history';

/** Identities for a prediction made outside the GitHub App (CLI, benchmarks): stable per repository and commits. */
export function localPredictionIds(repoFullName: string, baseSha: string, headSha: string) {
  return {
    id: prefixedId('pred_', `${repoFullName}\0${baseSha}\0${headSha}`),
    repoId: prefixedId('repo_', repoFullName),
    prId: prefixedId('pr_', `${repoFullName}\0${headSha}`),
  };
}

export const NO_HISTORY_WARNING: PredictionWarning = {
  code: 'low_history',
  message: 'No history was supplied: the history term is 0 and no co-change partners are shown',
};

/** The coverage used for test selection was uploaded for a commit more than `COVERAGE_STALE_DAYS` older than the base. */
export const COVERAGE_STALE_DAYS = 14;

export const COVERAGE_STALE_WARNING: PredictionWarning = {
  code: 'coverage_stale',
  message: `The uploaded test coverage is from a commit more than ${COVERAGE_STALE_DAYS} days older than the base; coverage-based test selection may miss tests`,
};
