// Noise filters for mining (pure): bots, excluded paths, whitespace-only changes, mass commits.
import picomatch from 'picomatch';

import type { RawCommit, RawFileChange } from './log.js';

export interface FilterConfig {
  /** Author name or email patterns (case-insensitive regex sources) treated as bots, besides `[bot]`. */
  botPatterns: readonly string[];
  /** Globs of lockfiles and generated files; their changes do not count. */
  excludeGlobs: readonly string[];
  /** A commit touching more than this many counted files is a mass commit (refactor, codemod, release). */
  maxFiles: number;
}

export const DEFAULT_FILTER_CONFIG: FilterConfig = {
  botPatterns: [
    '^dependabot',
    '^renovate',
    '^github-actions',
    '^greenkeeper',
    '^snyk-bot',
    'noreply@github.com$',
  ],
  excludeGlobs: [
    '**/package-lock.json',
    '**/pnpm-lock.yaml',
    '**/yarn.lock',
    '**/bun.lockb',
    '**/bun.lock',
    '**/npm-shrinkwrap.json',
    '**/Cargo.lock',
    '**/go.sum',
    '**/poetry.lock',
    '**/composer.lock',
    '**/Gemfile.lock',
    '**/*.min.js',
    '**/*.map',
    '**/*.snap',
    '**/dist/**',
    '**/build/**',
    '**/generated/**',
    '**/__generated__/**',
    '**/*.generated.*',
    '**/*.gen.*',
    '**/CHANGELOG.md',
  ],
  maxFiles: 50,
};

export type ExclusionReason = 'bot' | 'mass' | 'whitespace_only' | 'no_counted_files';

export interface FilteredFile extends RawFileChange {
  /** Matched an exclude glob (lockfile / generated). */
  excluded: boolean;
}

export interface FilteredCommit {
  isBot: boolean;
  isMass: boolean;
  /** Why the commit does not count for mining, or null when it counts. */
  excludedReason: ExclusionReason | null;
  files: FilteredFile[];
  /** Files that count: not excluded by glob and not whitespace-only. */
  countedFiles: string[];
}

export interface CompiledFilters {
  isBot(name: string, email: string): boolean;
  isExcludedPath(path: string): boolean;
  maxFiles: number;
}

export function compileFilters(config: FilterConfig = DEFAULT_FILTER_CONFIG): CompiledFilters {
  const bots = config.botPatterns.map((p) => new RegExp(p, 'i'));
  const excluded = picomatch([...config.excludeGlobs], { dot: true });
  return {
    isBot: (name, email) =>
      /\[bot\]/i.test(name) ||
      /\[bot\]/i.test(email) ||
      bots.some((b) => b.test(name) || b.test(email)),
    isExcludedPath: (path) => excluded(path),
    maxFiles: config.maxFiles,
  };
}

export function filterCommit(commit: RawCommit, filters: CompiledFilters): FilteredCommit {
  const files = commit.files.map((f) => ({ ...f, excluded: filters.isExcludedPath(f.path) }));
  const countedFiles = [
    ...new Set(files.filter((f) => !f.excluded && !f.whitespaceOnly).map((f) => f.path)),
  ].sort();
  const isBot = filters.isBot(commit.authorName, commit.authorEmail);
  const isMass = countedFiles.length > filters.maxFiles;
  const nonExcluded = files.filter((f) => !f.excluded);
  let excludedReason: ExclusionReason | null = null;
  if (isBot) excludedReason = 'bot';
  else if (isMass) excludedReason = 'mass';
  else if (nonExcluded.length > 0 && nonExcluded.every((f) => f.whitespaceOnly))
    excludedReason = 'whitespace_only';
  // Newer git (2.5x) omits a whitespace-only file from `--raw` as well under `-w`, so such a commit lists no files at
  // all; older git kept the raw entry (handled above). A commit with a parent and no files changed nothing but
  // whitespace as far as `-w` can tell (an empty commit is indistinguishable and equally uncounted).
  else if (files.length === 0 && commit.parents.length > 0) excludedReason = 'whitespace_only';
  else if (countedFiles.length === 0) excludedReason = 'no_counted_files';
  return { isBot, isMass, excludedReason, files, countedFiles };
}
