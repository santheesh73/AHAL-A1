// Primitive building blocks shared by every schema (Contract.md §1 Conventions).
import { z } from 'zod';

/** Crockford base32 (ULID alphabet). Examples in Contract.md use 10 chars; a full ULID has 26. */
const ULID_BODY = '[0-9A-HJKMNP-TV-Z]{10,26}';

export const ID_PREFIXES = {
  user: 'usr_',
  installation: 'inst_',
  repo: 'repo_',
  pullRequest: 'pr_',
  prediction: 'pred_',
  item: 'item_',
  dismissal: 'dis_',
  backtest: 'bt_',
  coverageUpload: 'cov_',
} as const;

const prefixedId = (prefix: string, name: string) =>
  z
    .string()
    .regex(new RegExp(`^${prefix}${ULID_BODY}$`), `Must be a ${prefix}… ID`)
    .meta({
      id: name,
      description: `Opaque ID with prefix \`${prefix}\`. Clients must not parse it.`,
    });

export const UserIdSchema = prefixedId(ID_PREFIXES.user, 'UserId');
export const InstallationIdSchema = prefixedId(ID_PREFIXES.installation, 'InstallationId');
export const RepoIdSchema = prefixedId(ID_PREFIXES.repo, 'RepoId');
export const PullRequestIdSchema = prefixedId(ID_PREFIXES.pullRequest, 'PullRequestId');
export const PredictionIdSchema = prefixedId(ID_PREFIXES.prediction, 'PredictionId');
export const ItemIdSchema = prefixedId(ID_PREFIXES.item, 'ItemId');
export const DismissalIdSchema = prefixedId(ID_PREFIXES.dismissal, 'DismissalId');
export const BacktestRunIdSchema = prefixedId(ID_PREFIXES.backtest, 'BacktestRunId');
export const CoverageUploadIdSchema = prefixedId(ID_PREFIXES.coverageUpload, 'CoverageUploadId');

/** ISO 8601 UTC timestamp with `Z`, e.g. `2026-11-29T10:15:30Z`. */
export const TimestampSchema = z.iso
  .datetime({ offset: false })
  .meta({ id: 'Timestamp', description: 'ISO 8601 timestamp in UTC with `Z`.' });

/** Week bucket start: a `YYYY-MM-DD` date that falls on a Monday. */
export const WeekStartSchema = z.iso
  .date()
  .refine((d) => new Date(`${d}T00:00:00Z`).getUTCDay() === 1, 'weekStart must be a Monday')
  .meta({ id: 'WeekStart', description: 'Week bucket start date (Monday), `YYYY-MM-DD`.' });

/** Fraction from 0 to 1 (0.18 = 18%). */
export const RateSchema = z
  .number()
  .min(0)
  .max(1)
  .meta({ id: 'Rate', description: 'Fraction from 0 to 1.' });

/** Integer score 0–100. */
export const ScoreSchema = z
  .number()
  .int()
  .min(0)
  .max(100)
  .meta({ id: 'Score', description: 'Integer 0–100.' });

/** Full 40-char lowercase git SHA. */
export const GitShaSchema = z
  .string()
  .regex(/^[0-9a-f]{40}$/, 'Must be a 40-character lowercase hex SHA')
  .meta({ id: 'GitSha' });

/** `sha256:` + 64 lowercase hex chars. */
export const Sha256HashSchema = z
  .string()
  .regex(/^sha256:[0-9a-f]{64}$/, 'Must be sha256:<64 hex>')
  .meta({ id: 'Sha256Hash' });

/** Absolute https URL. */
export const HttpsUrlSchema = z.url({ protocol: /^https$/ });

export const NonEmptyStringSchema = z.string().min(1);

export const NonNegativeIntSchema = z.number().int().min(0);

/** Opaque pagination cursor. */
export const CursorSchema = z.string().min(1).max(512).meta({ id: 'Cursor' });

/** `Page<T>` (Contract.md §4.2): `{ data: T[]; nextCursor: string | null }`. */
export const PageSchema = <T extends z.ZodType>(item: T, name: string) =>
  z
    .strictObject({
      data: z.array(item),
      nextCursor: CursorSchema.nullable(),
    })
    .meta({ id: `${name}Page`, description: `Cursor page of ${name}.` });

export type Page<T> = { data: T[]; nextCursor: string | null };

/** Adds an issue to a refinement context (Zod 4). */
export const issue = (ctx: z.RefinementCtx, message: string, path: (string | number)[] = []) =>
  ctx.addIssue({ code: 'custom', message, path });
