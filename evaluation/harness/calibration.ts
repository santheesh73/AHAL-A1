// Calibration dataset (B10, ADR 0020): one row per replayed PR with the seven normalised risk terms and a binary
// outcome, for `backend/calibration`. Unlike `samplePrs` (labelled PRs only, for recall), the sample is uniform over
// eligible PRs, so clean changes are represented at their natural rate. Deterministic: FNV(sha) order per window.
import { labelsFor, type PrLabels } from './labels.js';
import type { Windows } from './sample.js';
import type { MinedData, ReplayPr } from './types.js';
import { cmp, fnv32 } from './util.js';

export const CALIBRATION_ROW_VERSION = 1;

export type CalibrationSplit = 'fit' | 'evaluation';

export interface CalibrationPr extends ReplayPr {
  split: CalibrationSplit;
  labels: PrLabels;
}

export interface CalibrationSample {
  eligible: { fit: number; evaluation: number };
  prs: CalibrationPr[];
}

/** Sample sizes per window: `fitShare` of `n` (rounded) from the fit window, the rest from the evaluation window. */
export function splitSizes(n: number, fitShare: number): { fit: number; evaluation: number } {
  if (!Number.isInteger(n) || n < 2) throw new RangeError('sample size must be an integer ≥ 2');
  const fit = Math.min(n - 1, Math.max(1, Math.round(n * fitShare)));
  return { fit, evaluation: n - fit };
}

const fnvOrder = (a: ReplayPr, b: ReplayPr) => fnv32(a.sha) - fnv32(b.sha) || cmp(a.sha, b.sha);

/** The first `fit` / `evaluation` PRs of each window in FNV order, labelled or not; fit rows first. */
export function sampleCalibrationPrs(
  mined: MinedData,
  windows: Pick<Windows, 'fit' | 'evaluation'>,
  sizes: { fit: number; evaluation: number },
): CalibrationSample {
  const take = (prs: readonly ReplayPr[], n: number, split: CalibrationSplit): CalibrationPr[] =>
    [...prs]
      .sort(fnvOrder)
      .slice(0, n)
      .map((pr) => ({ ...pr, split, labels: labelsFor(mined, pr) }));
  return {
    eligible: { fit: windows.fit.length, evaluation: windows.evaluation.length },
    prs: [
      ...take(windows.fit, sizes.fit, 'fit'),
      ...take(windows.evaluation, sizes.evaluation, 'evaluation'),
    ],
  };
}

export interface CalibrationRow {
  v: typeof CALIBRATION_ROW_VERSION;
  /** Benchmark name (e.g. `trpc`) or `owner/name` for live data. */
  repo: string;
  sha: string;
  split: CalibrationSplit;
  /** The seven terms' normalised values in [0, 1], keyed by term name. */
  terms: Record<string, number>;
  /** The score these terms produced with the weights in `weightsVersion` (for comparison only). */
  score: number;
  weightsVersion: string;
  /** 1 when the change later needed a fix: an SZZ-attributed fix, or a revert / hotfix within 14 days. */
  label: 0 | 1;
  labelSources: { szz: number; revert: number; hotfix: number };
}

export function calibrationRow(input: {
  repo: string;
  pr: Pick<CalibrationPr, 'sha' | 'split' | 'labels'>;
  risk: { score: number; weightsVersion: string; terms: { name: string; normalized: number }[] };
}): CalibrationRow {
  const sources = { szz: 0, revert: 0, hotfix: 0 };
  for (const f of input.pr.labels.fixes) sources[f.method] += 1;
  const terms: Record<string, number> = {};
  for (const t of [...input.risk.terms].sort((a, b) => cmp(a.name, b.name)))
    terms[t.name] = t.normalized;
  return {
    v: CALIBRATION_ROW_VERSION,
    repo: input.repo,
    sha: input.pr.sha,
    split: input.pr.split,
    terms,
    score: input.risk.score,
    weightsVersion: input.risk.weightsVersion,
    label: input.pr.labels.fixes.length > 0 ? 1 : 0,
    labelSources: sources,
  };
}
