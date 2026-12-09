// @ahal/outcomes — the outcome tracker (B8, ADR 0018): ingests GitHub Actions runs (jobs and JUnit test cases), and
// links each merged PR's prediction to what happened in the 14 days after the merge — CI failures, reverts, hotfixes
// and SZZ-attributed fixes — for calibration (B10).
export type { OutcomeType, OutcomePhase, OutcomeRecord } from '@ahal/db';
export * from './xml.js';
export * from './junit.js';
export * from './zip.js';
export * from './ingest.js';
export * from './link.js';
export * from './track.js';
export * from './export.js';
