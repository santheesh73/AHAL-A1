// @ahal/core-risk — pure, deterministic risk score (7 terms, weights as input, bands), test selection, ranking and
// report assembly (B4, ADR 0014). Same inputs → byte-identical output (no clocks, no randomness, no I/O).
export * from './weights.js';
export * from './terms.js';
export * from './score.js';
export * from './tests.js';
export * from './report.js';
export * from './fixtures.js';
