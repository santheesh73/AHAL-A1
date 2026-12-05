// Risk weights are an input (hard rule: core never fetches them). `V0_HANDSET` is the documented starting point
// (ADR 0014) until B10 publishes calibrated weights.
import type { RiskTermName } from '@ahal/contracts';

/** The seven terms in contract order. Core may not import runtime values from @ahal/contracts. */
export const TERM_NAMES = [
  'fan_in',
  'depth',
  'public_surface',
  'test_gap',
  'history',
  'uncertainty',
  'size',
] as const satisfies readonly RiskTermName[];

// Fails to compile if the contract gains a term this list lacks.
type Missing = Exclude<RiskTermName, (typeof TERM_NAMES)[number]>;
const exhaustive: Missing extends never ? true : never = true;
void exhaustive;

export interface RiskWeights {
  /** e.g. "v0-handset" | "pooled-2026-12-07". */
  version: string;
  /** false until a published calibration exists. */
  calibrated: boolean;
  /** β0. */
  intercept: number;
  /** βᵢ per term. */
  terms: Readonly<Record<RiskTermName, number>>;
}

/**
 * Hand-set v0 weights: an unremarkable change (every term 0) scores σ(−3) ≈ 5, every term at 1 scores ≈ 98.
 * Public surface and history weigh most (they are what reviewers miss), uncertainty least (it says what we could not
 * see, not that the change is risky).
 */
export const V0_HANDSET: RiskWeights = {
  version: 'v0-handset',
  calibrated: false,
  intercept: -3,
  terms: {
    fan_in: 1.2,
    depth: 0.8,
    public_surface: 1.5,
    test_gap: 1.0,
    history: 1.2,
    uncertainty: 0.6,
    size: 0.7,
  },
};

export function assertWeights(w: RiskWeights): void {
  if (w.version.length === 0) throw new RangeError('weights.version must not be empty');
  if (!Number.isFinite(w.intercept)) throw new RangeError('weights.intercept must be finite');
  for (const name of TERM_NAMES)
    if (!Number.isFinite(w.terms[name]))
      throw new RangeError(`weights.terms.${name} must be finite`);
}
