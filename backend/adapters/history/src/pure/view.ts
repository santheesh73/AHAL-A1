// What history says at a cutoff (pure): the read model every consumer uses (B4 risk, B5 backtests).
// Input is everything mined; output depends only on commits strictly before `asOf` and links known before it.
import { before, knownBefore, type AsOf } from './asof.js';
import {
  cochangePairs,
  DEFAULT_COCHANGE_CONFIG,
  inWindow,
  missingPartners,
  type CochangeConfig,
  type CochangePair,
  type MissingPartner,
} from './cochange.js';
import type { MinedCommit } from './commits.js';
import type { BugLink } from './links.js';

/** The stored shape of a mined commit (what `store` reads back): no message, no email. */
export interface HistoryCommit {
  sha: string;
  seq: number;
  committedAt: number;
  prNumber: number | null;
  /** Counted files (empty when the commit is excluded). */
  counted: readonly string[];
  renames: readonly (readonly [string, string])[];
}

export const historyCommit = (c: MinedCommit): HistoryCommit => ({
  sha: c.sha,
  seq: c.seq,
  committedAt: c.committedAt,
  prNumber: c.flags.prNumber,
  counted: c.counted,
  renames: c.files
    .filter((f) => f.status === 'R' && f.oldPath !== null)
    .map((f) => [f.oldPath!, f.path] as const),
});

export interface FileHistory {
  file: string;
  /** Counted commits touching the file in the window. */
  commits: number;
  /** Of those, commits known (before the cutoff) to have induced a bug. */
  bugInducing: number;
  /** bugInducing / commits (0 when no commits). */
  bugRate: number;
}

export interface HistoryView {
  asOf: AsOf;
  /** Commits before the cutoff (all, not windowed). */
  commitCount: number;
  pairs: CochangePair[];
  missingPartners: MissingPartner[];
  files: FileHistory[];
  /** Links usable at the cutoff (sorted). */
  links: BugLink[];
}

export function historyView(input: {
  commits: readonly HistoryCommit[];
  links: readonly BugLink[];
  asOf: AsOf;
  changedFiles: readonly string[];
  config?: CochangeConfig;
  /** Position of `asOf.sha` on the mined line, when `commits` does not include it (store reads). */
  cutoffSeq?: number;
}): HistoryView {
  const config = input.config ?? DEFAULT_COCHANGE_CONFIG;
  const cutoffSeq = input.cutoffSeq ?? input.commits.find((c) => c.sha === input.asOf.sha)?.seq;
  const isVisible = before(input.asOf, cutoffSeq);
  const visible = input.commits.filter(isVisible);
  // A link is usable when it was knowable before the cutoff (knownAt >= its fix's commit time, so the fix is before
  // the cutoff time too) and its fix is not a commit placed after the cutoff on the line (clock skew).
  const hidden = new Set(input.commits.filter((c) => !isVisible(c)).map((c) => c.sha));
  const links = input.links.filter(
    (l) => knownBefore(input.asOf, l.knownAt) && !hidden.has(l.fixSha),
  );
  const windowed = inWindow(visible, input.asOf.timestamp, config.windowDays);
  const pairs = cochangePairs(windowed, config);
  // A commit counts as bug-inducing for a file only when a link names that file.
  const inducing = new Map<string, Set<string>>();
  for (const l of links) {
    const files = inducing.get(l.inducingSha) ?? new Set<string>();
    for (const f of l.files) files.add(f);
    inducing.set(l.inducingSha, files);
  }
  const files = [...new Set(input.changedFiles)].sort().map((file) => {
    const touching = windowed.filter((c) => c.counted.includes(file));
    const bugInducing = touching.filter((c) => inducing.get(c.sha)?.has(file) === true).length;
    return {
      file,
      commits: touching.length,
      bugInducing,
      bugRate: touching.length === 0 ? 0 : bugInducing / touching.length,
    };
  });
  return {
    asOf: input.asOf,
    commitCount: visible.length,
    pairs,
    missingPartners: missingPartners(pairs, input.changedFiles),
    files,
    links,
  };
}
