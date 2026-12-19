// Calibration runs (B10, ADR 0020): risk weights fitted by `ahal-calibration fit` (backend/calibration), published by
// `ahal calibration publish`, resolved per repository by the worker. The weights file is validated with Zod on the way
// in, and rows are validated again on the way out (Zod at every DB JSON boundary).
import { z } from 'zod';

import { RiskTermNameSchema, type RiskTermName } from '@ahal/contracts';

import type { DbClient } from './client.js';

/** Same threshold as backend/calibration: `calibrated` needs held-out ECE at or under this. */
export const ECE_TARGET = 0.05;
/** Same as backend/calibration: fewer held-out rows than this cannot show calibration. */
export const MIN_HELD_OUT = 50;

const finite = z.number().refine(Number.isFinite, 'must be finite');
/** Term weights are ≥ 0 (ADR 0020: a term may not lower risk). */
const TermsSchema = z
  .record(RiskTermNameSchema, z.number().nonnegative().refine(Number.isFinite, 'must be finite'))
  .refine(
    (t) => RiskTermNameSchema.options.every((name) => name in t),
    'every risk term needs a weight',
  );
const TERM_KEYS = RiskTermNameSchema.options;
const BinSchema = z.object({
  lower: finite,
  upper: finite,
  n: z.number().int().nonnegative(),
  meanPredicted: finite,
  observed: finite,
});

export const CalibrationWeightSchema = z.object({
  scope: z.enum(['pooled', 'repo']),
  repo: z.string().min(1).nullable(),
  version: z.string().min(1).max(200),
  intercept: finite,
  terms: TermsSchema,
  calibrated: z.boolean(),
  ece: finite.nullable(),
  eceInterval: z.tuple([finite, finite]).nullable(),
  reliability: z.array(BinSchema),
  n: z.object({ fit: z.number().int().nonnegative(), evaluation: z.number().int().nonnegative() }),
  positives: z.object({
    fit: z.number().int().nonnegative(),
    evaluation: z.number().int().nonnegative(),
  }),
});
export type CalibrationWeight = z.infer<typeof CalibrationWeightSchema>;

/** `weights.json` v1, as `ahal-calibration fit` writes it (only the fields publishing needs are checked strictly). */
export const CalibrationFileSchema = z.object({
  v: z.literal(1),
  input: z.object({
    rows: z.number().int().positive(),
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
  }),
  weights: z.array(CalibrationWeightSchema).min(1),
});
export type CalibrationFile = z.infer<typeof CalibrationFileSchema>;

export interface CalibrationRun {
  version: string;
  scope: 'pooled' | 'repo';
  /** owner/name for scope 'repo', else null. */
  repoKey: string | null;
  intercept: number;
  terms: Record<RiskTermName, number>;
  ece: number | null;
  calibrated: boolean;
  active: boolean;
  fitN: number;
  heldOutN: number;
  positives: number;
  inputDigest: string;
  createdAt: string;
}

/** The weights core scores with (structurally `RiskWeights` from @ahal/core-risk). */
export interface ActiveWeights {
  version: string;
  calibrated: boolean;
  intercept: number;
  terms: Record<RiskTermName, number>;
}

const RowSchema = z.object({
  version: z.string(),
  scope: z.enum(['pooled', 'repo']),
  repo_key: z.string().nullable(),
  intercept: z.number(),
  terms: TermsSchema,
  ece: z.number().nullable(),
  calibrated: z.boolean(),
  active: z.boolean(),
  fit_n: z.number().int(),
  held_out_n: z.number().int(),
  positives: z.number().int(),
  input_digest: z.string(),
  created_at: z.date(),
});

const toRun = (raw: unknown): CalibrationRun => {
  const r = RowSchema.parse(raw);
  return {
    version: r.version,
    scope: r.scope,
    repoKey: r.repo_key,
    intercept: r.intercept,
    terms: r.terms,
    ece: r.ece,
    calibrated: r.calibrated,
    active: r.active,
    fitN: r.fit_n,
    heldOutN: r.held_out_n,
    positives: r.positives,
    inputDigest: r.input_digest,
    createdAt: r.created_at.toISOString(),
  };
};

/**
 * `calibrated` is re-derived here rather than trusted from the file: a published reliability curve and held-out ECE
 * at or under the target.
 */
export const isCalibrated = (w: CalibrationWeight): boolean =>
  w.reliability.length > 0 &&
  w.ece !== null &&
  w.ece <= ECE_TARGET &&
  w.n.evaluation >= MIN_HELD_OUT;

export interface PublishOptions {
  /** Maps a weights entry's `repo` (benchmark name or owner/name) to the owner/name the worker looks up. */
  repoKey: (repo: string) => string;
  /** Make every published calibrated entry the active one for its scope and key. */
  activate: boolean;
  /** Also activate entries that missed the calibration bar (ECE target, held-out size). Off by default. */
  allowUncalibrated?: boolean;
}

export interface PublishResult {
  inserted: string[];
  /** Versions already present (same version = same input digest and scope, so the same weights). */
  existing: string[];
  activated: string[];
  /** With `activate`: entries left inactive because they are not calibrated (see `allowUncalibrated`). */
  notActivated: string[];
}

/** Publish every entry of a weights file in one transaction. Idempotent by version. */
export async function publishCalibration(
  client: DbClient,
  file: unknown,
  options: PublishOptions,
): Promise<PublishResult> {
  const doc = CalibrationFileSchema.parse(file);
  const result: PublishResult = { inserted: [], existing: [], activated: [], notActivated: [] };
  const tx = await client.pool.connect();
  try {
    await tx.query('BEGIN');
    for (const w of doc.weights) {
      if ((w.scope === 'repo') !== (w.repo !== null))
        throw new Error(`weights ${w.version}: scope ${w.scope} with repo ${String(w.repo)}`);
      // Lower case: GitHub names are case-insensitive, and one key must have one active row.
      const repoKey = w.repo === null ? null : options.repoKey(w.repo).toLowerCase();
      const { rowCount } = await tx.query(
        `INSERT INTO calibration_runs (version, scope, repo_key, intercept, terms, ece, ece_interval, reliability,
                                       fit_n, held_out_n, positives, calibrated, input_digest)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
         ON CONFLICT (version) DO NOTHING`,
        [
          w.version,
          w.scope,
          repoKey,
          w.intercept,
          JSON.stringify(w.terms),
          w.ece,
          w.eceInterval === null ? null : JSON.stringify(w.eceInterval),
          JSON.stringify(w.reliability),
          w.n.fit,
          w.n.evaluation,
          w.positives.fit + w.positives.evaluation,
          isCalibrated(w),
          doc.input.sha256,
        ],
      );
      if (rowCount === 1) result.inserted.push(w.version);
      else {
        // The same version must mean the same weights: a refit that changed them under an old name is refused.
        const { rows } = await tx.query<{
          intercept: number;
          terms: unknown;
          scope: string;
          repo_key: string | null;
        }>('SELECT intercept, terms, scope, repo_key FROM calibration_runs WHERE version = $1', [
          w.version,
        ]);
        const old = rows[0]!;
        const sameTerms = TERM_KEYS.every(
          (k) => (TermsSchema.parse(old.terms) as Record<string, number>)[k] === w.terms[k],
        );
        if (!(
          old.intercept === w.intercept &&
          old.scope === w.scope &&
          old.repo_key === repoKey &&
          sameTerms
        ))
          throw new Error(`version ${w.version} is already published with different weights`);
        result.existing.push(w.version);
      }
      if (options.activate) {
        if (isCalibrated(w) || options.allowUncalibrated === true) {
          await activate(tx, w.version, true);
          result.activated.push(w.version);
        } else result.notActivated.push(w.version);
      }
    }
    await tx.query('COMMIT');
    return result;
  } catch (err) {
    await tx.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    tx.release();
  }
}

type Queryable = Pick<DbClient['pool'], 'query'>;

async function activate(q: Queryable, version: string, allowUncalibrated: boolean): Promise<void> {
  const { rows } = await q.query<{ scope: string; repo_key: string | null; calibrated: boolean }>(
    'SELECT scope, repo_key, calibrated FROM calibration_runs WHERE version = $1',
    [version],
  );
  const row = rows[0];
  if (row === undefined) throw new Error(`unknown calibration version ${version}`);
  // Uncalibrated weights replace the hand-set v0 weights for every repository they cover, so it takes a deliberate
  // choice: the worker scores with them, and the report says calibrated: false.
  if (!row.calibrated && !allowUncalibrated)
    throw new Error(
      `version ${version} is not calibrated (ECE above ${ECE_TARGET} or under ${MIN_HELD_OUT} held-out rows); ` +
        'pass --allow-uncalibrated to activate it anyway',
    );
  await q.query(
    `UPDATE calibration_runs SET active = false
     WHERE active AND scope = $1 AND coalesce(repo_key, '') = coalesce($2, '') AND version <> $3`,
    [row.scope, row.repo_key, version],
  );
  await q.query('UPDATE calibration_runs SET active = true WHERE version = $1', [version]);
}

/** Make one published version the active one for its scope and key. Uncalibrated versions need `allowUncalibrated`. */
export async function activateCalibration(
  client: DbClient,
  version: string,
  options: { allowUncalibrated?: boolean } = {},
): Promise<void> {
  const tx = await client.pool.connect();
  try {
    await tx.query('BEGIN');
    await activate(tx, version, options.allowUncalibrated === true);
    await tx.query('COMMIT');
  } catch (err) {
    await tx.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    tx.release();
  }
}

const SELECT = `SELECT version, scope, repo_key, intercept, terms, ece, calibrated, active, fit_n, held_out_n, positives,
                       input_digest, created_at FROM calibration_runs`;

/** Every published run, newest first. */
export async function listCalibrations(client: DbClient): Promise<CalibrationRun[]> {
  const { rows } = await client.pool.query(`${SELECT} ORDER BY created_at DESC, id DESC`);
  return rows.map(toRun);
}

/**
 * The weights for a repository: its own active row, else the active pooled row, else null (the caller falls back to
 * the hand-set v0 weights). A calibrated row wins over an uncalibrated one: a repository whose own fit missed the
 * ECE target is scored with the calibrated pooled weights when there are some.
 */
export async function activeWeights(
  client: DbClient,
  repoFullName: string,
): Promise<ActiveWeights | null> {
  const { rows } = await client.pool.query(
    `${SELECT} WHERE active AND ((scope = 'repo' AND repo_key = lower($1)) OR scope = 'pooled')
     ORDER BY calibrated DESC, (scope = 'repo') DESC LIMIT 1`,
    [repoFullName],
  );
  if (rows.length === 0) return null;
  const run = toRun(rows[0]);
  return {
    version: run.version,
    calibrated: run.calibrated,
    intercept: run.intercept,
    terms: run.terms,
  };
}
