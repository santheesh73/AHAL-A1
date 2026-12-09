// Outcome export for calibration (B8 → B10, ADR 0018): one JSON line per outcome window — the prediction's score,
// band, weights version and term contributions, the window, its outcomes and the dismissals of its items. Ordered
// by tenant, repository, merge time and prediction ID; the same database gives the same bytes.
import { z } from 'zod';

import { PredictionReportSchema } from '@ahal/contracts';
import { canonicalJson } from '@ahal/core-graph';
import {
  liveInstallations,
  outcomeExportRows,
  withTenant,
  type DbClient,
  type OutcomeExportRow,
} from '@ahal/db';

const Iso = z.string().min(1);
const Sha = z.string().regex(/^[0-9a-f]{40}$/);

/** Line schema of `ahal outcomes export` (v1). Documented in the package README for B10. */
export const OutcomeExportLineSchema = z.strictObject({
  v: z.literal(1),
  installationId: z.string().regex(/^inst_/),
  repoId: z.string().regex(/^repo_/),
  repo: z.string(),
  prId: z.string().regex(/^pr_/),
  prNumber: z.number().int().positive(),
  prediction: z.strictObject({
    id: z.string().regex(/^pred_/),
    headSha: Sha,
    createdAt: Iso,
    score: z.number().int().min(0).max(100),
    band: z.enum(['low', 'medium', 'high']),
    calibrated: z.boolean(),
    weightsVersion: z.string().min(1),
    terms: z.array(
      z.strictObject({
        name: z.string(),
        rawValue: z.number(),
        normalized: z.number(),
        contribution: z.number(),
      }),
    ),
    /** IDs of the report's shown items, in rank order (dismissals refer to them). */
    itemIds: z.array(z.string()),
    estMinutesSaved: z.number().nullable(),
  }),
  window: z.strictObject({
    mergeSha: Sha,
    mergedAt: Iso,
    closesAt: Iso,
    closedAt: Iso.nullable(),
    headMatches: z.boolean(),
    pendingReason: z.string().nullable(),
  }),
  outcomes: z.array(
    z.strictObject({
      type: z.enum(['ci_fail', 'revert', 'hotfix', 'szz', 'error']),
      phase: z.enum(['pr_head', 'post_merge']),
      ref: z.string(),
      files: z.array(z.string()),
      observedAt: Iso,
      detail: z.record(z.string(), z.unknown()),
    }),
  ),
  dismissals: z.array(
    z.strictObject({
      itemId: z.string(),
      reason: z.string(),
      userId: z.string(),
      createdAt: Iso,
      undoneAt: Iso.nullable(),
    }),
  ),
});
export type OutcomeExportLine = z.infer<typeof OutcomeExportLineSchema>;

export function exportLine(installationId: string, row: OutcomeExportRow): OutcomeExportLine {
  const report = PredictionReportSchema.parse(row.report);
  return OutcomeExportLineSchema.parse({
    v: 1,
    installationId,
    repoId: row.repoId,
    repo: row.repoFullName,
    prId: row.prId,
    prNumber: row.prNumber,
    prediction: {
      id: row.window.predictionId,
      headSha: report.headSha,
      createdAt: report.createdAt,
      score: report.risk.score,
      band: report.risk.band,
      calibrated: report.risk.calibrated,
      weightsVersion: report.risk.weightsVersion,
      terms: report.risk.terms.map((t) => ({
        name: t.name,
        rawValue: t.rawValue,
        normalized: t.normalized,
        contribution: t.contribution,
      })),
      itemIds: report.items.map((i) => i.id),
      estMinutesSaved: report.tests.estMinutesSaved,
    },
    window: {
      mergeSha: row.window.mergeSha,
      mergedAt: row.window.mergedAt,
      closesAt: row.window.closesAt,
      closedAt: row.window.closedAt,
      headMatches: row.window.headMatches,
      pendingReason: row.window.pendingReason,
    },
    outcomes: row.outcomes,
    dismissals: row.dismissals,
  });
}

/**
 * Writes the export through `write` (one canonical JSON line each, keys sorted). All live installations unless
 * `installationId` names one. Returns the number of lines.
 */
export async function exportOutcomes(
  db: DbClient,
  options: {
    installationId?: string;
    repoId?: string;
    closedOnly?: boolean;
    write: (line: string) => Promise<void> | void;
  },
): Promise<number> {
  const tenants = options.installationId
    ? [options.installationId]
    : (await liveInstallations(db)).map((i) => i.id);
  let n = 0;
  for (const tenant of tenants) {
    const rows = await withTenant(db, tenant, (tx) =>
      outcomeExportRows(tx, {
        ...(options.repoId ? { repoId: options.repoId } : {}),
        ...(options.closedOnly ? { closedOnly: true } : {}),
      }),
    );
    for (const row of rows) {
      await options.write(`${canonicalJson(exportLine(tenant, row))}\n`);
      n++;
    }
  }
  return n;
}
