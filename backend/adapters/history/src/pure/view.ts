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
}): HistoryView {
  const config = input.config ?? DEFAULT_COCHANGE_CONFIG;
  const cutoffSeq = input.commits.find((c) => c.sha === input.asOf.sha)?.seq;
  const visible = input.commits.filter(before(input.asOf, cutoffSeq));
  const visibleShas = new Set(visible.map((c) => c.sha));
  const links = input.links.filter(
    (l) => knownBefore(input.asOf, l.knownAt) && visibleShas.has(l.fixSha),
  );
  const windowed = inWindow(visible, input.asOf.timestamp, config.windowDays);
  const pairs = cochangePairs(windowed, config);
  const inducing = new Set(links.map((l) => l.inducingSha));
  const files = [...new Set(input.changedFiles)].sort().map((file) => {
    const touching = windowed.filter((c) => c.counted.includes(file));
    const bugInducing = touching.filter((c) => inducing.has(c.sha)).length;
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
