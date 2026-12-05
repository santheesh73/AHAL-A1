// Metrics (preregistration §4): recall@k, precision@k and the recall-vs-budget curve over file rankings, macro-
// averaged over PRs that have labels; test-selection recall and CI time saved from T1.
import { METHODS, type Method, type Rankings } from '../baselines/index.js';
import { round4 } from './util.js';

export const CURVE_KS = [5, 10, 25, 50, 100] as const;
export type CurveK = (typeof CURVE_KS)[number];

export interface Scores {
  recall: Record<CurveK, number>;
  precisionAt10: number;
  precisionAt25: number;
}

export const hitsAt = (ranked: readonly string[], labels: ReadonlySet<string>, k: number) =>
  ranked.slice(0, k).filter((f) => labels.has(f)).length;

/** null when there are no labels (recall undefined). Precision divides by k even when fewer files are ranked. */
export function scoreRanking(
  ranked: readonly string[],
  labels: ReadonlySet<string>,
): Scores | null {
  if (labels.size === 0) return null;
  const recall = Object.fromEntries(
    CURVE_KS.map((k) => [k, hitsAt(ranked, labels, k) / labels.size]),
  ) as Record<CurveK, number>;
  return {
    recall,
    precisionAt10: hitsAt(ranked, labels, 10) / 10,
    precisionAt25: hitsAt(ranked, labels, 25) / 25,
  };
}

export interface PrScores {
  /** Labels and rankings as they are (changed files included). */
  primary: Record<Method, Scores> | null;
  /** Labels and rankings without the PR's changed files: what the diff alone does not show. */
  beyondDiff: Record<Method, Scores> | null;
}

export function scorePr(
  rankings: Rankings,
  labels: readonly string[],
  changed: readonly string[],
): PrScores {
  const changedSet = new Set(changed);
  const all = new Set(labels);
  const outside = new Set(labels.filter((f) => !changedSet.has(f)));
  const per = (set: ReadonlySet<string>, drop: boolean) => {
    if (set.size === 0) return null;
    return Object.fromEntries(
      METHODS.map((m) => [
        m,
        scoreRanking(drop ? rankings[m].filter((f) => !changedSet.has(f)) : rankings[m], set)!,
      ]),
    ) as Record<Method, Scores>;
  };
  return { primary: per(all, false), beyondDiff: per(outside, true) };
}

export interface MethodSummary {
  method: Method;
  prs: number;
  recall: Record<CurveK, number>;
  precisionAt10: number;
  precisionAt25: number;
}

/** Macro average per method over the PRs that have scores (rounded to 4 decimals). */
export function summarise(scores: readonly (Record<Method, Scores> | null)[]): MethodSummary[] {
  const present = scores.filter((s) => s !== null);
  const mean = (xs: number[]) =>
    xs.length === 0 ? 0 : round4(xs.reduce((a, b) => a + b, 0) / xs.length);
  return METHODS.map((method) => ({
    method,
    prs: present.length,
    recall: Object.fromEntries(
      CURVE_KS.map((k) => [k, mean(present.map((s) => s[method].recall[k]))]),
    ) as Record<CurveK, number>,
    precisionAt10: mean(present.map((s) => s[method].precisionAt10)),
    precisionAt25: mean(present.map((s) => s[method].precisionAt25)),
  }));
}

export interface TestSelectionSample {
  /** Test files that killed a mutant in the PR's changed code (T1 test labels). */
  killing: readonly string[];
  /** Test files AHAL selected (B4). */
  selected: readonly string[];
  /** Per test file duration in ms, when known (whole suite). */
  durations: Readonly<Record<string, number>> | null;
}

export interface TestSelectionSummary {
  prs: number;
  recall: number;
  /** 1 − selected time / suite time, mean over PRs with durations; null when none have them. */
  ciTimeSaved: number | null;
}

export function testSelectionSummary(
  samples: readonly TestSelectionSample[],
): TestSelectionSummary | null {
  const withLabels = samples.filter((s) => s.killing.length > 0);
  if (withLabels.length === 0) return null;
  const recall =
    withLabels.reduce((sum, s) => {
      const sel = new Set(s.selected);
      return sum + s.killing.filter((t) => sel.has(t)).length / s.killing.length;
    }, 0) / withLabels.length;
  const timed = withLabels.filter((s) => s.durations !== null);
  const saved = timed
    .map((s) => {
      const d = s.durations!;
      const total = Object.values(d).reduce((a, b) => a + b, 0);
      if (total <= 0) return null;
      const sel = s.selected.reduce((a, f) => a + (d[f] ?? 0), 0);
      return 1 - sel / total;
    })
    .filter((x) => x !== null);
  return {
    prs: withLabels.length,
    recall: round4(recall),
    ciTimeSaved:
      saved.length === 0 ? null : round4(saved.reduce((a, b) => a + b, 0) / saved.length),
  };
}

/** Kickoff §6 stop rule: AHAL recall@25 must beat co-change-only by at least 5 points. */
export const STOP_RULE_MARGIN = 0.05;

export function stopRule(summary: readonly MethodSummary[]) {
  const at25 = (m: Method) => summary.find((s) => s.method === m)?.recall[25] ?? 0;
  const margin = round4(at25('ahal') - at25('cochange'));
  return {
    ahal: at25('ahal'),
    cochange: at25('cochange'),
    margin,
    triggered: margin < STOP_RULE_MARGIN,
  };
}
