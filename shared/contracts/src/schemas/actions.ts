// Contract.md §14 S05–S06: the GitHub Actions endpoints (B11). Authenticated by the workflow's own GitHub OIDC token.
import { z } from 'zod';

import {
  CoverageUploadIdSchema,
  GitShaSchema,
  issue,
  NonEmptyStringSchema,
  NonNegativeIntSchema,
} from './common.js';

/** Caps on one S05 upload (Contract.md §14). Bodies over the byte cap get 413 before parsing. */
export const COVERAGE_UPLOAD_LIMITS = {
  /** Decompressed request body. */
  maxBytes: 10 * 1024 * 1024,
  maxEntries: 200_000,
  maxRangesPerEntry: 10_000,
  maxPathLength: 1024,
} as const;

/** A repo-relative POSIX path: no leading `/`, no `\`, no `.`/`..` segments, no NUL. */
export const RepoRelativePathSchema = z
  .string()
  .min(1)
  .max(COVERAGE_UPLOAD_LIMITS.maxPathLength)
  .refine(
    (p) =>
      !p.startsWith('/') &&
      !p.includes('\\') &&
      !p.includes('\0') &&
      p.split('/').every((s) => s !== '' && s !== '.' && s !== '..'),
    'Must be a repo-relative POSIX path without "." or ".." segments',
  )
  .meta({ id: 'RepoRelativePath' });

export const CoverageRunnerSchema = z.enum(['vitest', 'jest']).meta({ id: 'CoverageRunner' });
export type CoverageRunner = z.infer<typeof CoverageRunnerSchema>;

/** Line numbers are stored as Postgres `integer`. */
const MAX_LINE = 2_147_483_647;

/** 1-based inclusive line range [start, end]. */
const LineRangeSchema = z
  .tuple([z.number().int().min(1).max(MAX_LINE), z.number().int().min(1).max(MAX_LINE)])
  .refine(([s, e]) => s <= e, 'start must be ≤ end');

export const CoverageEntrySchema = z
  .strictObject({
    /** The test file that was run alone. */
    testFile: RepoRelativePathSchema,
    /** A source file it executed. */
    file: RepoRelativePathSchema,
    /** Executed lines of `file`, as sorted non-overlapping ranges. */
    ranges: z.array(LineRangeSchema).min(1).max(COVERAGE_UPLOAD_LIMITS.maxRangesPerEntry),
  })
  .superRefine((e, ctx) => {
    for (let i = 1; i < e.ranges.length; i++)
      if (e.ranges[i]![0] <= e.ranges[i - 1]![1]) {
        issue(ctx, 'ranges must be sorted and non-overlapping', ['ranges', i]);
        return;
      }
  })
  .meta({ id: 'CoverageEntry' });
export type CoverageEntry = z.infer<typeof CoverageEntrySchema>;

export const CoverageUploadRequestSchema = z
  .strictObject({
    v: z.literal(1),
    /** The commit the tests ran on; must equal the OIDC token's `sha` claim. */
    sha: GitShaSchema,
    runner: CoverageRunnerSchema,
    /** At least one: an empty run is not uploaded (it would hide the previous coverage). */
    entries: z.array(CoverageEntrySchema).min(1).max(COVERAGE_UPLOAD_LIMITS.maxEntries),
  })
  .meta({
    id: 'CoverageUploadRequest',
    description:
      'Per-test line coverage: paths and line numbers only, never source. May be sent gzip-compressed (Content-Encoding: gzip).',
  });
export type CoverageUploadRequest = z.infer<typeof CoverageUploadRequestSchema>;

export const CoverageUploadAcceptedSchema = z
  .strictObject({
    uploadId: CoverageUploadIdSchema,
    entries: NonNegativeIntSchema,
  })
  .meta({ id: 'CoverageUploadAccepted' });
export type CoverageUploadAccepted = z.infer<typeof CoverageUploadAcceptedSchema>;

export const ActionsOidcHeadersSchema = z
  .looseObject({ authorization: z.string().regex(/^Bearer \S+$/) })
  .meta({
    id: 'ActionsOidcHeaders',
    description: 'Authorization: Bearer <GitHub Actions OIDC token>.',
  });

export const SelectedTestsQuerySchema = z
  .strictObject({
    pr: z.coerce.number().int().min(1),
    sha: GitShaSchema,
  })
  .meta({ id: 'SelectedTestsQuery' });
export type SelectedTestsQuery = z.infer<typeof SelectedTestsQuerySchema>;

export const SelectedTestsModeSchema = z
  .enum(['selected', 'all', 'pending'])
  .meta({ id: 'SelectedTestsMode' });

export const SelectedTestsResponseSchema = z
  .strictObject({
    /** `selected`: run only `files`. `all`: run the full suite. `pending`: ask again shortly. */
    mode: SelectedTestsModeSchema,
    /** Why this mode, e.g. "gate not met: recall 0.91 < 0.95". */
    reason: NonEmptyStringSchema,
    runner: z.enum(['jest', 'vitest', 'unknown']).nullable(),
    /** The selection's command when `mode` is `selected`, else null. */
    command: z.string().min(1).nullable(),
    /** Repo-relative test files to run when `mode` is `selected`, else empty. */
    files: z.array(NonEmptyStringSchema),
  })
  .superRefine((r, ctx) => {
    if (r.mode !== 'selected' && (r.files.length > 0 || r.command !== null))
      issue(ctx, 'files and command are only set when mode is selected', ['mode']);
    if (
      r.mode === 'selected' &&
      (r.command === null || r.runner === null || r.runner === 'unknown')
    )
      issue(ctx, 'selected needs a known runner and a command', ['mode']);
  })
  .meta({ id: 'SelectedTestsResponse' });
export type SelectedTestsResponse = z.infer<typeof SelectedTestsResponseSchema>;
