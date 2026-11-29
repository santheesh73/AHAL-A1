// @ahal/core-impact — pure, deterministic: diff hunks → changed symbols → classified affected set
// (STATIC / HISTORY / BOTH). Implemented in B2.
import type { ImpactSource } from '@ahal/contracts';

export const MILESTONE = 'B2';

export interface DiffHunk {
  file: string;
  newStart: number;
  newLines: number;
}

export interface ImpactItem {
  symbolId: string;
  depth: number;
  source: ImpactSource;
}

export interface ImpactResult {
  changed: string[];
  affected: ImpactItem[];
}

/** Computes the merged blast radius for a diff (B2). Co-change data is passed in, never fetched. */
export function computeImpact(_hunks: readonly DiffHunk[]): ImpactResult {
  throw new Error(`computeImpact: not implemented yet (planned for milestone ${MILESTONE})`);
}
