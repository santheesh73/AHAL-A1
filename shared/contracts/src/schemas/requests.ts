// Path, query and header schemas for every endpoint (Contract.md §6–§14).
// Query values arrive as strings; numeric parameters use z.coerce. Comma lists stay strings
// validated by regex (OpenAPI-friendly); handlers split them.
import { z } from 'zod';

import {
  CursorSchema,
  DismissalIdSchema,
  InstallationIdSchema,
  ItemIdSchema,
  PredictionIdSchema,
  RepoIdSchema,
} from './common.js';
import {
  ANALYSIS_STATUSES,
  ImpactSourceSchema,
  PrStateSchema,
  RISK_BANDS,
  WindowSchema,
} from './enums.js';

export const DEFAULT_PAGE_LIMIT = 25;
export const MAX_PAGE_LIMIT = 100;

const commaList = (values: readonly string[], name: string) => {
  const one = `(${values.join('|')})`;
  return z
    .string()
    .regex(new RegExp(`^${one}(,${one})*$`), `Comma-separated list of ${values.join(', ')}`)
    .meta({
      description: `Comma-separated list of ${name}, e.g. \`${values.slice(0, 2).join(',')}\`.`,
    });
};

export const LimitQuerySchema = z.coerce
  .number()
  .int()
  .min(1)
  .max(MAX_PAGE_LIMIT)
  .default(DEFAULT_PAGE_LIMIT);
const SearchQuerySchema = z.string().min(1).max(200);

// ── Path params ────────────────────────────────────────────────────────────
export const RepoParamsSchema = z.strictObject({ repoId: RepoIdSchema });
export const PullRequestParamsSchema = z.strictObject({
  repoId: RepoIdSchema,
  prNumber: z.coerce.number().int().min(1).meta({ description: 'GitHub PR number.' }),
});
export const PredictionParamsSchema = z.strictObject({ predictionId: PredictionIdSchema });
export const PredictionItemParamsSchema = z.strictObject({
  predictionId: PredictionIdSchema,
  itemId: ItemIdSchema,
});
export const DismissalParamsSchema = z.strictObject({ dismissalId: DismissalIdSchema });

// ── Query ──────────────────────────────────────────────────────────────────
/** E01: returnTo must be a relative path on the web app (absolute URLs → /login?error=bad_request). */
export const LoginQuerySchema = z.object({
  returnTo: z
    .string()
    .regex(/^\/(?![/\\])[^\s]*$/, 'returnTo must be a relative path')
    .default('/repos'),
});

/** E02: GitHub sends `code` + `state`, or `error` (e.g. access_denied) + `state` when the user cancels. */
export const OAuthCallbackQuerySchema = z
  .object({
    code: z.string().min(1).optional(),
    state: z.string().min(1),
    error: z.string().min(1).optional(),
    error_description: z.string().optional(),
  })
  .refine((q) => q.code !== undefined || q.error !== undefined, {
    message: 'code is required',
    path: ['code'],
  });

export const ListReposQuerySchema = z.object({
  installationId: InstallationIdSchema.optional(),
  q: SearchQuerySchema.optional(),
  cursor: CursorSchema.optional(),
  limit: LimitQuerySchema,
});

export const OverviewQuerySchema = z.object({ window: WindowSchema.default('30d') });

export const ListPullRequestsQuerySchema = z.object({
  state: z.union([PrStateSchema, z.literal('all')]).default('open'),
  band: commaList(RISK_BANDS, 'RiskBand').optional(),
  status: commaList(ANALYSIS_STATUSES, 'AnalysisStatus').optional(),
  q: SearchQuerySchema.optional(),
  sort: z.enum(['updated', 'risk']).default('updated'),
  cursor: CursorSchema.optional(),
  limit: LimitQuerySchema,
});

export const GraphQuerySchema = z.object({
  depth: z.coerce.number().int().min(1).max(6).default(6),
  source: commaList(ImpactSourceSchema.options, 'ImpactSource').optional(),
  limit: z.coerce.number().int().min(50).max(2000).default(500),
});

// ── Headers ────────────────────────────────────────────────────────────────
export const CsrfHeadersSchema = z.looseObject({ 'x-csrf-token': z.string().min(1) });
export const SettingsPatchHeadersSchema = z.looseObject({
  'x-csrf-token': z.string().min(1),
  'if-match': z.string().min(1).optional(),
});
