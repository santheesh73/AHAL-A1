// T1 outcome of one PR (Stryker on the PR's changed symbols). Failures are outcomes, never hidden.
export interface MutantCounts {
  total: number;
  killed: number;
  survived: number;
  noCoverage: number;
  timeout: number;
  other: number;
}

export interface T1Outcome {
  status: 'ok' | 'failed' | 'no_mutants';
  error: string | null;
  mutants: MutantCounts;
  /** Test files that killed at least one mutant (T1 test labels). */
  killingTests: string[];
  /** Files on the head-graph path from a killing test to a mutated symbol (T1 structural labels). */
  structural: string[];
  /** Per test file duration in ms (one plain suite run), when known. */
  durations: Record<string, number> | null;
  wallMs: number;
}
