// The replay population (ADR 0015): first-parent commits are PRs (base = the commit before on the line), split by
// position into a fit window (first 70 %, for B10 and any tuning) and an evaluation window (last 30 %, minus a
// label-maturity margin before the pin), sampled deterministically by FNV order.
import type { BugLink, HistoryCommit } from '@ahal/history';

import { labelsFor, type PrLabels } from './labels.js';
import { cmp, DAY, fnv32, isCodeFile } from './util.js';

/** What `ahal history backfill` writes, as far as the harness needs it. */
export interface MinedData {
  /** The mined head (the repository pin). */
  head: string;
  commits: readonly HistoryCommit[];
  links: readonly BugLink[];
}

export interface WindowConfig {
  /** Share of the line (by position) used for fitting; the rest is evaluated. */
  fitShare: number;
  /** PRs committed within this many days of the pin are not evaluated (their labels have not had time to appear). */
  maturityDays: number;
}

export const DEFAULT_WINDOW: WindowConfig = { fitShare: 0.7, maturityDays: 60 };

export interface ReplayPr {
  sha: string;
  seq: number;
  committedAt: number;
  prNumber: number | null;
  baseSha: string;
  baseCommittedAt: number;
  /** Counted files of the PR commit. */
  files: readonly string[];
}

export interface Windows {
  /** First sequence number of the evaluation window. */
  evalStartSeq: number;
  /** Last commit time an evaluated PR may have (pin − maturity). */
  maturityCutoff: number;
  pin: { sha: string; seq: number; committedAt: number };
  /** Candidate PRs (code change, has a base) in each window. */
  fit: ReplayPr[];
  evaluation: ReplayPr[];
}

const line = (mined: MinedData) => [...mined.commits].sort((a, b) => a.seq - b.seq);

export function splitWindows(mined: MinedData, config: WindowConfig = DEFAULT_WINDOW): Windows {
  if (!(config.fitShare > 0 && config.fitShare < 1))
    throw new RangeError('fitShare must be in (0, 1)');
  const commits = line(mined);
  const pin = commits.at(-1);
  if (!pin) throw new RangeError('no mined commits');
  if (pin.sha !== mined.head)
    throw new RangeError('the mined head is not the last commit on the line');
  const evalStartSeq = commits[Math.floor(commits.length * config.fitShare)]!.seq;
  const maturityCutoff = pin.committedAt - config.maturityDays * DAY;
  const bySeq = new Map(commits.map((c) => [c.seq, c]));
  const fit: ReplayPr[] = [];
  const evaluation: ReplayPr[] = [];
  for (const c of commits) {
    const base = bySeq.get(c.seq - 1);
    if (!base || !c.counted.some(isCodeFile)) continue;
    const pr: ReplayPr = {
      sha: c.sha,
      seq: c.seq,
      committedAt: c.committedAt,
      prNumber: c.prNumber,
      baseSha: base.sha,
      baseCommittedAt: base.committedAt,
      files: c.counted,
    };
    if (c.seq < evalStartSeq) fit.push(pr);
    else if (c.committedAt <= maturityCutoff) evaluation.push(pr);
  }
  return {
    evalStartSeq,
    maturityCutoff,
    pin: { sha: pin.sha, seq: pin.seq, committedAt: pin.committedAt },
    fit,
    evaluation,
  };
}

export interface SampledPr extends ReplayPr {
  labels: PrLabels;
}

export interface Sample {
  /** Candidates in the window. */
  eligible: number;
  /** Of those, with at least one T2 / T3 label. */
  labelled: number;
  prs: SampledPr[];
}

/** Labelled candidates in FNV(sha) order (ties by SHA), the first `n`. */
export function samplePrs(mined: MinedData, candidates: readonly ReplayPr[], n: number): Sample {
  if (!Number.isInteger(n) || n < 1) throw new RangeError('sample size must be a positive integer');
  const labelled = candidates
    .map((pr) => ({ ...pr, labels: labelsFor(mined, pr) }))
    .filter((pr) => pr.labels.all.length > 0);
  const prs = labelled.sort((a, b) => fnv32(a.sha) - fnv32(b.sha) || cmp(a.sha, b.sha)).slice(0, n);
  return { eligible: candidates.length, labelled: labelled.length, prs };
}
