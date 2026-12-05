// History as of a PR's base (hard rule 5): the only place the harness reads mined history for a prediction.
// Everything here depends on commits strictly before the base and links known before it — the leakage test
// appends future commits and links and checks that nothing returned here changes.
import {
  before,
  cochangePairs,
  historyView,
  inWindow,
  type AsOf,
  type CochangePair,
  type HistoryView,
} from '@ahal/history';

import type { MinedData, ReplayPr } from './types.js';

/** Co-change config of the `cochange` baseline: every pair counts; the ranking (confidence, support) decides. */
export const BASELINE_COCHANGE = { windowDays: 730, minSupport: 1, minConfidence: 0 } as const;

export interface HistoryAtBase {
  asOf: AsOf;
  /** B3's read model at the base (B4's history term and HISTORY items come from it). */
  view: HistoryView;
  /** Unthresholded co-change pairs from the changed files (the `cochange` baseline). */
  pairs: CochangePair[];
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

export function historyAtBase(
  mined: MinedData,
  pr: Pick<ReplayPr, 'baseSha' | 'baseCommittedAt' | 'seq'>,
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
  const windowed = inWindow(visible, asOf.timestamp, BASELINE_COCHANGE.windowDays);
  // Only commits that touch a changed file (under any earlier name) can pair with one: rename closure first.
  const names = new Set(changedFiles);
  const newestFirst = [...windowed].sort((a, b) => b.seq - a.seq);
  for (const c of newestFirst)
    for (const [oldPath, newPath] of c.renames) if (names.has(newPath)) names.add(oldPath);
  // Other commits keep only their renames (no support), so partners are still reported under their latest name.
  const touching = windowed.map((c) =>
    c.counted.some((f) => names.has(f)) ? c : { ...c, counted: [] as string[] },
  );
  const changed = new Set(changedFiles);
  const pairs = cochangePairs(touching, BASELINE_COCHANGE).filter((p) => changed.has(p.from));
  return { asOf, view, pairs };
}
