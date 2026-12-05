// The seven risk terms: raw value → 0–1, each with a sentence a reviewer can check (kickoff §B4, ADR 0014).
import type { RiskTermName } from '@ahal/contracts';
import { buildReverseIndex, compareStrings, type GraphSnapshot } from '@ahal/core-graph';
import type { DiffFile, ImpactItem, ImpactResult } from '@ahal/core-impact';

import { TERM_NAMES } from './weights.js';

/**
 * Repository-wide distribution the `fan_in` term is ranked against: computed on the base snapshot (the indexed
 * commit, cacheable per commit and unaffected by the PR's own edges).
 */
export interface RepoStats {
  /** `log1p(direct dependents)` of every non-test symbol, ascending. */
  fanInLog1p: readonly number[];
}

/** What B3's `historyView` says at the PR's base commit (structurally a subset of it). */
export interface HistoryInput {
  /** Usual partners of the changed files that the change does not touch. */
  missingPartners: readonly {
    file: string;
    partner: string;
    support: number;
    confidence: number;
  }[];
  /** Per-file history of the changed files inside the window. */
  files: readonly { file: string; commits: number; bugInducing: number }[];
  /**
   * Every co-change partner of the changed files at the base that the change does not touch, below the history
   * term's thresholds too (ADR 0015,
   * B5 iteration 2). Optional: they only extend the ranking (graph nodes after every ranked item); they never change
   * the score or the listed items.
   */
  partners?: readonly {
    file: string;
    partner: string;
    support: number;
    confidence: number;
  }[];
}

export interface TermValue {
  name: RiskTermName;
  rawValue: number;
  /** 0–1, rounded to 4 decimals (the score uses this value). */
  normalized: number;
  explanation: string;
}

export interface TermInput {
  impact: ImpactResult;
  diff: readonly DiffFile[];
  history: HistoryInput | null;
  repoStats: RepoStats | null;
  /** Changed symbol IDs that some test reaches (test selection). */
  testedChanged: ReadonlySet<string>;
}

/** Normalisation caps (ADR 0014): the raw value at which a log-scaled term reaches 1. */
export const CAPS = { publicSurface: 10, uncertainty: 20, size: 1000 } as const;

const round4 = (x: number) => Math.round(x * 10_000) / 10_000;
const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
const logCapped = (n: number, cap: number) => clamp01(Math.log1p(n) / Math.log1p(cap));
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Per-symbol direct dependents (distinct resolved callers / importers), non-test symbols only. */
export function repoStats(snapshot: GraphSnapshot): RepoStats {
  const index = buildReverseIndex(snapshot.edges);
  const values = snapshot.symbols
    .filter((s) => !s.isTest)
    .map((s) => Math.log1p(new Set((index.incoming.get(s.id) ?? []).map((e) => e.src)).size));
  return { fanInLog1p: values.sort((a, b) => a - b) };
}

/** Mid-rank percentile of `x` in an ascending list: share below plus half the ties. 0 for an empty list. */
export function percentile(sorted: readonly number[], x: number): number {
  if (sorted.length === 0) return 0;
  let below = 0;
  let equal = 0;
  for (const v of sorted) {
    if (v < x) below += 1;
    else if (v === x) equal += 1;
  }
  return (below + equal / 2) / sorted.length;
}

/** Changed symbols a test could cover: not tests themselves, not deleted. */
export const testableChanged = (impact: ImpactResult): ImpactItem[] =>
  impact.changed.filter((i) => !i.isTest && i.change !== 'deleted');

export const linesChanged = (diff: readonly DiffFile[]): number =>
  diff.reduce(
    (sum, f) =>
      sum + [...f.added, ...f.removed].reduce((s, [start, end]) => s + (end - start + 1), 0),
    0,
  );

export function computeTerms(input: TermInput): TermValue[] {
  const { impact, diff, history, repoStats: stats, testedChanged } = input;
  const all = [...impact.changed, ...impact.affected];

  // Production dependents only: tests calling the change are what test selection is for, not blast radius.
  const direct = impact.affected.filter((i) => i.depth === 1 && !i.isTest).length;
  const fanIn: TermValue = {
    name: 'fan_in',
    rawValue: direct,
    // No dependents → 0, whatever share of the repository also has none (a mid-rank percentile would give > 0).
    normalized: stats && direct > 0 ? percentile(stats.fanInLog1p, Math.log1p(direct)) : 0,
    explanation:
      direct === 0
        ? 'Nothing depends directly on the changed code'
        : `${plural(direct, 'symbol')} depend${direct === 1 ? 's' : ''} directly on the changed code` +
          (stats ? '' : ' (no repository statistics yet)'),
  };

  const depthReached = impact.stats.maxDepthReached;
  const depth: TermValue = {
    name: 'depth',
    rawValue: depthReached,
    normalized: clamp01(depthReached / 6),
    explanation:
      depthReached === 0
        ? 'Impact does not propagate beyond the changed code'
        : `Impact propagates ${plural(depthReached, 'level')}`,
  };

  const publicCount = all.filter((i) => i.isPublicSurface).length;
  const publicSurface: TermValue = {
    name: 'public_surface',
    rawValue: publicCount,
    normalized: logCapped(publicCount, CAPS.publicSurface),
    explanation:
      publicCount === 0
        ? 'Reaches no route, job or exported API'
        : `Reaches ${plural(publicCount, 'route, job or exported API', 'routes, jobs or exported APIs')}`,
  };

  const testable = testableChanged(impact);
  const untested = testable.filter((i) => !testedChanged.has(i.symbolId)).length;
  const gapShare = testable.length === 0 ? 0 : untested / testable.length;
  const testGap: TermValue = {
    name: 'test_gap',
    rawValue: round4(gapShare),
    normalized: round4(gapShare),
    explanation:
      testable.length === 0
        ? 'No changed code that a test could cover'
        : untested === 0
          ? `Every changed symbol is reached by a test (${testable.length})`
          : `${untested} of ${plural(testable.length, 'changed symbol')} ${untested === 1 ? 'has' : 'have'} no test`,
  };

  let historyTerm: TermValue;
  if (!history) {
    historyTerm = {
      name: 'history',
      rawValue: 0,
      normalized: 0,
      explanation: 'No history available for this repository yet',
    };
  } else {
    const partners = [...new Set(history.missingPartners.map((p) => p.partner))].sort(
      compareStrings,
    );
    const partnerScore = history.missingPartners.reduce((m, p) => Math.max(m, p.confidence), 0);
    const commits = history.files.reduce((s, f) => s + f.commits, 0);
    const inducing = history.files.reduce((s, f) => s + f.bugInducing, 0);
    const bugRate = commits === 0 ? 0 : inducing / commits;
    const mean = round4(clamp01((partnerScore + bugRate) / 2));
    const partnerText =
      partners.length === 0
        ? 'No usual co-change partner is missing'
        : `${plural(partners.length, 'usual co-change partner')} ${partners.length === 1 ? 'is' : 'are'} not in this diff`;
    const bugText =
      commits === 0
        ? 'the changed files have no history in the window'
        : `the changed files induced bugs in ${inducing} of ${plural(commits, 'commit')}`;
    historyTerm = {
      name: 'history',
      rawValue: mean,
      normalized: mean,
      explanation: `${partnerText}; ${bugText}`,
    };
  }

  const unresolved = impact.unresolved.count;
  const uncertainty: TermValue = {
    name: 'uncertainty',
    rawValue: unresolved,
    normalized: logCapped(unresolved, CAPS.uncertainty),
    explanation:
      unresolved === 0
        ? 'Every reference in the affected code was resolved'
        : `${plural(unresolved, 'reference')} could not be resolved`,
  };

  const lines = linesChanged(diff);
  const size: TermValue = {
    name: 'size',
    rawValue: lines,
    normalized: logCapped(lines, CAPS.size),
    explanation: `${plural(lines, 'line')} changed in ${plural(diff.length, 'file')}`,
  };

  const byName: Record<RiskTermName, TermValue> = {
    fan_in: fanIn,
    depth,
    public_surface: publicSurface,
    test_gap: testGap,
    history: historyTerm,
    uncertainty,
    size,
  };
  return TERM_NAMES.map((n) => ({ ...byName[n], normalized: round4(byName[n].normalized) }));
}
