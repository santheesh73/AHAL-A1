// score = round(100 · σ(β0 + Σ βᵢzᵢ)); contributions split the score by βᵢzᵢ with largest-remainder rounding, so they
// sum exactly to it (kickoff §B4, ADR 0014).
import type { Risk, RiskBand, RiskTerm } from '@ahal/contracts';
import { compareStrings } from '@ahal/core-graph';

import type { TermValue } from './terms.js';
import { assertWeights, TERM_NAMES, type RiskWeights } from './weights.js';

export const BAND_LOW_BELOW = 30;
export const BAND_HIGH_ABOVE = 65;

export const bandOf = (score: number): RiskBand =>
  score < BAND_LOW_BELOW ? 'low' : score > BAND_HIGH_ABOVE ? 'high' : 'medium';

const sigmoid = (x: number) => 1 / (1 + Math.exp(-x));

/**
 * Splits `total` points in proportion to `parts` (all ≥ 0, sum > 0): floors, then hands the remaining points to the
 * largest fractional parts, ties broken by key. The result sums exactly to `total`.
 */
export function largestRemainder(
  total: number,
  parts: readonly { key: string; value: number }[],
): Map<string, number> {
  const sum = parts.reduce((s, p) => s + p.value, 0);
  const shares = parts.map((p) => {
    const exact = (total * p.value) / sum;
    const floor = Math.floor(exact);
    return { key: p.key, floor, frac: exact - floor };
  });
  let left = total - shares.reduce((s, p) => s + p.floor, 0);
  const order = [...shares].sort((a, b) => b.frac - a.frac || compareStrings(a.key, b.key));
  const out = new Map(shares.map((s) => [s.key, s.floor]));
  for (const s of order) {
    if (left <= 0) break;
    out.set(s.key, out.get(s.key)! + 1);
    left -= 1;
  }
  return out;
}

/**
 * The contract `Risk` for seven term values. Degenerate cases (ADR 0014): when no term carries any positive weighted
 * signal the score is 0 (nothing to attribute it to); a term with a negative weighted value contributes 0.
 */
export function scoreRisk(terms: readonly TermValue[], weights: RiskWeights): Risk {
  assertWeights(weights);
  const byName = new Map(terms.map((t) => [t.name, t]));
  if (byName.size !== TERM_NAMES.length || terms.length !== TERM_NAMES.length)
    throw new RangeError('scoreRisk needs each of the 7 terms exactly once');
  const weighted = TERM_NAMES.map((name) => {
    const t = byName.get(name)!;
    if (!(t.normalized >= 0 && t.normalized <= 1))
      throw new RangeError(`term ${name}: normalized must be in [0, 1]`);
    return { key: name, value: weights.terms[name] * t.normalized };
  });
  const positive = weighted.map((w) => ({ key: w.key, value: Math.max(0, w.value) }));
  const signal = positive.reduce((s, p) => s + p.value, 0);
  const linear = weights.intercept + weighted.reduce((s, w) => s + w.value, 0);
  const score = signal > 0 ? Math.round(100 * sigmoid(linear)) : 0;
  const shares =
    signal > 0 && score > 0 ? largestRemainder(score, positive) : new Map<string, number>();
  const out: RiskTerm[] = TERM_NAMES.map((name) => {
    const t = byName.get(name)!;
    return {
      name,
      rawValue: t.rawValue,
      normalized: t.normalized,
      contribution: shares.get(name) ?? 0,
      explanation: t.explanation,
    };
  }).sort((a, b) => b.contribution - a.contribution || compareStrings(a.name, b.name));
  return {
    score,
    band: bandOf(score),
    calibrated: weights.calibrated,
    weightsVersion: weights.version,
    terms: out,
  };
}
