// History as of a PR's base, as B4's `HistoryInput` (hard rule 5). Shared by the CLI, the backtest harness (moved here
// from evaluation/harness/history.ts in B6, ADR 0015 amendment) and the GitHub App worker (through `historyAt`), so one
// leakage-tested reader serves every prediction. Pure.
import { before, type AsOf } from './asof.js';
import { cochangePairs, inWindow, type CochangePair } from './cochange.js';
import type { BugLink } from './links.js';
import { historyView, type HistoryCommit, type HistoryView } from './view.js';

/** Co-change config of the partner list (and the `cochange` baseline): every pair counts; the ranking decides. */
export const BASELINE_COCHANGE = { windowDays: 730, minSupport: 1, minConfidence: 0 } as const;

export interface HistoryAtBase {
  asOf: AsOf;
  /** B3's read model at the base (B4's history term and HISTORY items come from it). */
  view: HistoryView;
  /** Unthresholded co-change pairs from the changed files (the ranking's partner tail; the `cochange` baseline). */
  pairs: CochangePair[];
}

/**
 * Unthresholded co-change pairs from the changed files over `visible` commits (already strictly before the base).
 * Commits that touch a changed file under any earlier name count; others keep only their renames, so partners are
 * reported under their latest name.
 */
export function partnerPairs(
  visible: readonly HistoryCommit[],
  asOfTimestamp: number,
  changedFiles: readonly string[],
): CochangePair[] {
  const windowed = inWindow(visible, asOfTimestamp, BASELINE_COCHANGE.windowDays);
  const names = new Set(changedFiles);
  const newestFirst = [...windowed].sort((a, b) => b.seq - a.seq);
  for (const c of newestFirst)
    for (const [oldPath, newPath] of c.renames) if (names.has(newPath)) names.add(oldPath);
  const touching = windowed.map((c) =>
    c.counted.some((f) => names.has(f)) ? c : { ...c, counted: [] as string[] },
  );
  const changed = new Set(changedFiles);
  return cochangePairs(touching, BASELINE_COCHANGE).filter((p) => changed.has(p.from));
}

/**
 * B4's `HistoryInput` (structural) at the base: the thresholded view for the history term and HISTORY items, plus
 * every co-change partner the change does not touch (`partners`, ADR 0015 iteration 2) for the ranking's tail.
 */
export function historyInputOf(
  h: Pick<HistoryAtBase, 'view' | 'pairs'>,
  changedFiles: readonly string[],
) {
  const changed = new Set(changedFiles);
  return {
    missingPartners: h.view.missingPartners,
    files: h.view.files.map((f) => ({
      file: f.file,
      commits: f.commits,
      bugInducing: f.bugInducing,
    })),
    partners: h.pairs
      .filter((p) => !changed.has(p.to))
      .map((p) => ({ file: p.from, partner: p.to, support: p.support, confidence: p.confidence })),
  };
}

/** History at a base from in-memory mined data (a `history backfill --out` file). */
export function historyAtBase(
  mined: { commits: readonly HistoryCommit[]; links: readonly BugLink[] },
  pr: { baseSha: string; baseCommittedAt: number; seq: number },
  changedFiles: readonly string[],
): HistoryAtBase {
  const asOf: AsOf = { sha: pr.baseSha, timestamp: pr.baseCommittedAt };
  const cutoffSeq = pr.seq - 1;
  const view = historyView({
    commits: mined.commits,
    links: mined.links,
    asOf,
    changedFiles,
    cutoffSeq,
  });
  const visible = mined.commits.filter(before(asOf, cutoffSeq));
  return { asOf, view, pairs: partnerPairs(visible, asOf.timestamp, changedFiles) };
}
