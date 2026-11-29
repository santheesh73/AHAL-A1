// @ahal/core-risk — pure, deterministic risk score (7 terms, v0 weights, bands) and test selection.
// Implemented in B4. Same inputs → byte-identical output (no clocks, no randomness).
import type { Risk, RiskTermName, TestSelection } from '@ahal/contracts';

export const MILESTONE = 'B4';

export type Weights = Readonly<Record<RiskTermName, number>>;

export interface RiskInputs {
  fanIn: number;
  depth: number;
  publicSurface: number;
  testGap: number;
  history: number;
  unresolved: number;
  linesChanged: number;
}

/** Scores a change with the given weights (B4). */
export function scoreRisk(_inputs: RiskInputs, _weights: Weights, _weightsVersion: string): Risk {
  throw new Error(`scoreRisk: not implemented yet (planned for milestone ${MILESTONE})`);
}

/** Selects tests by static reachability ∪ coverage (B4). */
export function selectTests(_changedSymbols: readonly string[]): TestSelection {
  throw new Error(`selectTests: not implemented yet (planned for milestone ${MILESTONE})`);
}
