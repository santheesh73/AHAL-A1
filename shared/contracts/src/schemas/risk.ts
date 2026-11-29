// Contract.md §4.2 RiskTerm, Risk.
import { z } from 'zod';

import { issue, NonEmptyStringSchema, RateSchema, ScoreSchema } from './common.js';
import { RISK_TERM_NAMES, RiskBandSchema, RiskTermNameSchema } from './enums.js';

export const RiskTermSchema = z
  .strictObject({
    name: RiskTermNameSchema,
    /** e.g. fan_in = 42 dependents */
    rawValue: z.number(),
    normalized: RateSchema,
    /** Points added to the 0–100 score. */
    contribution: z.number().min(0).max(100),
    /** e.g. "42 symbols depend on the changed code" */
    explanation: NonEmptyStringSchema,
  })
  .meta({ id: 'RiskTerm' });
export type RiskTerm = z.infer<typeof RiskTermSchema>;

export const RiskSchema = z
  .strictObject({
    score: ScoreSchema,
    band: RiskBandSchema,
    /** false until a published calibration exists. */
    calibrated: z.boolean(),
    /** e.g. "v0-handset" | "pooled-2026-12-07" */
    weightsVersion: NonEmptyStringSchema,
    /** Always all 7 terms, sorted by contribution desc. */
    terms: z.array(RiskTermSchema).length(RISK_TERM_NAMES.length),
  })
  .superRefine((r, ctx) => {
    const names = new Set(r.terms.map((t) => t.name));
    if (names.size !== RISK_TERM_NAMES.length)
      issue(ctx, 'terms must contain each of the 7 terms exactly once', ['terms']);
    for (let i = 1; i < r.terms.length; i++) {
      if (r.terms[i]!.contribution > r.terms[i - 1]!.contribution)
        issue(ctx, 'terms must be sorted by contribution desc', ['terms', i, 'contribution']);
    }
  })
  .meta({ id: 'Risk' });
export type Risk = z.infer<typeof RiskSchema>;
