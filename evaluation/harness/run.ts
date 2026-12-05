// Assembling a backtest run: per-PR outcomes → summaries, the E14 `Backtest` object and a deterministic run ID.
import { createHash } from 'node:crypto';

import { BacktestSchema, type Backtest } from '@ahal/contracts';

import { METHODS, type Rankings } from '../baselines/index.js';
import type { T1Outcome } from '../mutation/types.js';
import type { PrLabels } from './labels.js';
import {
  CURVE_KS,
  scorePr,
  stopRule,
  summarise,
  testSelectionSummary,
  type MethodSummary,
  type PrScores,
  type TestSelectionSummary,
} from './metrics.js';
import type { WindowConfig } from './sample.js';

export interface PrOutcome {
  sha: string;
  baseSha: string;
  seq: number;
  prNumber: number | null;
  committedAt: number;
  status: 'ok' | 'failed';
  error: string | null;
  /** Changed code files (head paths). */
  changed: string[];
  labels: PrLabels;
  rankings: Rankings | null;
  /** B4 report inputHash of the prediction. */
  inputHash: string | null;
  /** B4-selected test files. */
  selectedTests: string[];
  t1: T1Outcome | null;
}

export interface RunConfig {
  /** `evaluation` for results; `fit` only to diagnose an iteration (never tuned on the evaluation window). */
  split: 'evaluation' | 'fit';
  sampleSize: number;
  window: WindowConfig;
  scip: boolean;
  install: boolean;
  mutationSample: number;
}

export interface RunMeta {
  repo: string;
  url: string;
  pin: string;
  minedHead: string;
  official: boolean;
  preregistrationHash: string;
  config: RunConfig;
  window: {
    evalStartSeq: number;
    maturityCutoff: number;
    pinCommittedAt: number;
    lineLength: number;
  };
  sample: { eligible: number; labelled: number; sampled: number };
}

export interface ScoredPr extends PrOutcome {
  scores: PrScores;
  t2: PrScores['primary'];
  t3: PrScores['primary'];
  t1Structural: PrScores['primary'];
}

export interface RunSummary {
  scored: number;
  failed: number;
  primary: MethodSummary[];
  beyondDiff: MethodSummary[];
  t2: MethodSummary[];
  t3: MethodSummary[];
  t1Structural: MethodSummary[];
  testSelection: TestSelectionSummary | null;
  stopRule: ReturnType<typeof stopRule>;
}

export interface BacktestRun {
  runId: string;
  meta: RunMeta;
  prs: ScoredPr[];
  summary: RunSummary;
}

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/**
 * `bt_` + 26 Crockford characters of sha256 over the run's identity: its setup and every PR's prediction (status,
 * inputHash, rankings). Same inputs and engine → same ID; an engine change that moves any ranking → a new ID.
 * T1 outcomes are left out (wall times vary between identical runs).
 */
export function runIdOf(meta: RunMeta, outcomes: readonly PrOutcome[]): string {
  const prs = outcomes.map((o) => [o.sha, o.status, o.inputHash, o.rankings]);
  const digest = createHash('sha256').update(JSON.stringify({ meta, prs }), 'utf8').digest();
  let bits = '';
  for (const byte of digest) bits += byte.toString(2).padStart(8, '0');
  let out = '';
  for (let i = 0; i < 26; i++) out += CROCKFORD[parseInt(bits.slice(i * 5, i * 5 + 5), 2)];
  return `bt_${out}`;
}

export function assembleRun(meta: RunMeta, outcomes: readonly PrOutcome[]): BacktestRun {
  const prs: ScoredPr[] = outcomes.map((o) => {
    const empty = { primary: null, beyondDiff: null };
    if (o.status !== 'ok' || !o.rankings)
      return { ...o, scores: empty, t2: null, t3: null, t1Structural: null };
    return {
      ...o,
      scores: scorePr(o.rankings, o.labels.all, o.changed),
      t2: scorePr(o.rankings, o.labels.t2, o.changed).primary,
      t3: scorePr(o.rankings, o.labels.t3, o.changed).primary,
      t1Structural:
        o.t1?.status === 'ok' ? scorePr(o.rankings, o.t1.structural, o.changed).primary : null,
    };
  });
  const ok = prs.filter((p) => p.status === 'ok');
  const primary = summarise(ok.map((p) => p.scores.primary));
  const summary: RunSummary = {
    scored: ok.length,
    failed: prs.length - ok.length,
    primary,
    beyondDiff: summarise(ok.map((p) => p.scores.beyondDiff)),
    t2: summarise(ok.map((p) => p.t2)),
    t3: summarise(ok.map((p) => p.t3)),
    t1Structural: summarise(ok.map((p) => p.t1Structural)),
    testSelection: testSelectionSummary(
      ok
        .filter((p) => p.t1?.status === 'ok')
        .map((p) => ({
          killing: p.t1!.killingTests,
          selected: p.selectedTests,
          durations: p.t1!.durations,
        })),
    ),
    stopRule: stopRule(primary),
  };
  return {
    runId: runIdOf(meta, outcomes),
    meta,
    prs,
    summary,
  };
}

/** The E14 `Backtest` object (validated). `completedAt` is the only field that varies between identical runs. */
export function toBacktest(run: BacktestRun, completedAt: string): Backtest {
  const s = run.summary;
  const ts = s.testSelection;
  const backtest: Backtest = {
    runId: run.runId,
    status: 'completed',
    preregistrationHash: run.meta.preregistrationHash,
    labelTiers: ts ? ['T1', 'T2', 'T3'] : ['T2', 'T3'],
    prCount: s.scored,
    completedAt,
    reportUrl: null,
    methods: s.primary.map((m) => ({
      method: m.method,
      recallAt10: m.recall[10],
      recallAt25: m.recall[25],
      precisionAt10: m.precisionAt10,
      precisionAt25: m.precisionAt25,
    })),
    recallCurve: METHODS.map((method) => ({
      method,
      points: CURVE_KS.map((k) => ({
        k,
        recall: s.primary.find((m) => m.method === method)!.recall[k],
      })),
    })),
    testSelection:
      ts && ts.ciTimeSaved !== null
        ? { recall: ts.recall, ciTimeSavedPercent: ts.ciTimeSaved }
        : null,
  };
  return BacktestSchema.parse(backtest);
}
