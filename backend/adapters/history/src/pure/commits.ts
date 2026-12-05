// Raw commits → mined commits: sequence numbers, filters and message flags (pure).
import {
  compileFilters,
  filterCommit,
  type CompiledFilters,
  type ExclusionReason,
  type FilteredFile,
} from './filters.js';
import type { RawCommit } from './log.js';
import { messageFlags, subjectOf, type MessageFlags } from './messages.js';

export interface MinedCommit {
  sha: string;
  parents: string[];
  /** Position on the default branch's first-parent line, oldest = 0. */
  seq: number;
  committedAt: number;
  authoredAt: number;
  /** Lower-cased author email: hashed before it is stored, never stored in clear. */
  authorKey: string;
  isBot: boolean;
  isMass: boolean;
  excludedReason: ExclusionReason | null;
  flags: MessageFlags;
  files: FilteredFile[];
  /** Files that count for mining (sorted). Empty when the commit is excluded. */
  counted: string[];
}

/** Subject lines, kept in memory during one mining run only (revert-by-title matching). */
export type Subjects = Map<string, string>;

/**
 * Turns `git log` output (newest first) into mined commits, oldest first, numbered from `startSeq`.
 * `subjects` (optional) collects subject lines for this run.
 */
export function mineCommits(
  raw: readonly RawCommit[],
  options: { startSeq?: number; filters?: CompiledFilters; subjects?: Subjects } = {},
): MinedCommit[] {
  const filters = options.filters ?? compileFilters();
  const start = options.startSeq ?? 0;
  const oldestFirst = [...raw].reverse();
  return oldestFirst.map((c, i) => {
    const f = filterCommit(c, filters);
    options.subjects?.set(c.sha, subjectOf(c.message));
    return {
      sha: c.sha,
      parents: c.parents,
      seq: start + i,
      committedAt: c.committedAt,
      authoredAt: c.authoredAt,
      authorKey: c.authorEmail.trim().toLowerCase(),
      isBot: f.isBot,
      isMass: f.isMass,
      excludedReason: f.excludedReason,
      flags: messageFlags(c.message),
      files: f.files,
      counted: f.excludedReason === null ? f.countedFiles : [],
    };
  });
}
