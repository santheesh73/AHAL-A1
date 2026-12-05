// Shared harness types (kept apart so labels, history and sampling do not import each other).
import type { BugLink, HistoryCommit } from '@ahal/history';

/** What `ahal history backfill` writes, as far as the harness needs it. */
export interface MinedData {
  /** The mined head (the repository pin). */
  head: string;
  commits: readonly HistoryCommit[];
  links: readonly BugLink[];
}

export interface ReplayPr {
  sha: string;
  seq: number;
  committedAt: number;
  prNumber: number | null;
  baseSha: string;
  baseCommittedAt: number;
  /** Counted files of the PR commit. */
  files: readonly string[];
}
