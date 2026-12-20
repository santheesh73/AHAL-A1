// Shared `public` schema (plan §6): installations, users, audit_log; B7: sessions and object_index.
// Per-tenant tables (repos, commits, graph_snapshots, …) live in one schema per installation (B2/B6).
import { sql } from 'drizzle-orm';
import {
  bigint,
  bigserial,
  boolean,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

export const installations = pgTable('installations', {
  /** inst_… */
  id: text('id').primaryKey(),
  githubInstallationId: bigint('github_installation_id', { mode: 'number' }).notNull().unique(),
  accountLogin: text('account_login').notNull(),
  /** 'organization' | 'user' (B7); null for rows written before B7 until the next installation event. */
  accountType: text('account_type'),
  plan: text('plan').notNull().default('free'),
  createdAt: timestamp('created_at', { withTimezone: true })
    .notNull()
    .default(sql`now()`),
  /** Set when the App is uninstalled; data deletion follows within 30 days (B9). */
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
  /** When the tenant's data must be deleted (deleted_at + 30 days, or now on request); B9 lifecycle job. */
  deletionDueAt: timestamp('deletion_due_at', { withTimezone: true }),
  /**
   * When the tenant's data was deleted (B9, ADR 0019). The row stays as a tombstone: IDs, dates and row counts,
   * with the account login replaced. Cleared if the App is installed again.
   */
  purgedAt: timestamp('purged_at', { withTimezone: true }),
  /** Rows deleted per table at purge time (numbers only). */
  purgeCounts: jsonb('purge_counts'),
  /** Set while the installation is suspended on GitHub: no analysis runs. */
  suspendedAt: timestamp('suspended_at', { withTimezone: true }),
});

export const users = pgTable('users', {
  /** usr_… */
  id: text('id').primaryKey(),
  githubUserId: bigint('github_user_id', { mode: 'number' }).notNull().unique(),
  login: text('login').notNull(),
  /** GitHub display name; null when the user has none. */
  name: text('name'),
  avatarUrl: text('avatar_url').notNull(),
});

/**
 * Dashboard sessions (B7, ADR 0017). The cookie carries a random ID; only its sha256 is stored, so a database leak
 * yields no usable session. The user's GitHub token (needed to check repository access) is stored encrypted
 * (AES-256-GCM, key derived from SESSION_SECRET) and deleted with the session.
 */
export const sessions = pgTable(
  'sessions',
  {
    idHash: text('id_hash').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    csrfToken: text('csrf_token').notNull(),
    githubToken: text('github_token').notNull(),
    githubTokenExpiresAt: timestamp('github_token_expires_at', { withTimezone: true }),
    githubRefreshToken: text('github_refresh_token'),
    githubRefreshExpiresAt: timestamp('github_refresh_expires_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .default(sql`now()`),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true })
      .notNull()
      .default(sql`now()`),
    /** Sliding: moved forward on use (14 days). */
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  },
  (t) => [index('sessions_user_idx').on(t.userId), index('sessions_expires_idx').on(t.expiresAt)],
);

/**
 * Where a tenant object lives (B7): E10–E13 address predictions and dismissals by ID alone, so the API needs their
 * installation (schema) and repository. Access is still checked on the repository.
 */
export const objectIndex = pgTable(
  'object_index',
  {
    /** pred_… or dis_…, or repo_… (B11: the tenant of a repository named by a GitHub Actions OIDC token) */
    id: text('id').primaryKey(),
    installationId: text('installation_id')
      .notNull()
      .references(() => installations.id, { onDelete: 'cascade' }),
    repoId: text('repo_id').notNull(),
  },
  (t) => [index('object_index_installation_idx').on(t.installationId)],
);

export const auditLog = pgTable(
  'audit_log',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    /** usr_… or a system actor such as "github-webhook". */
    actor: text('actor').notNull(),
    action: text('action').notNull(),
    target: text('target').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .default(sql`now()`),
  },
  (t) => [index('audit_log_target_created_at_idx').on(t.target, t.createdAt)],
);

/** One run of a lifecycle job (B9): deletions and retention. The staleness alert reads the last successful run. */
export const lifecycleRuns = pgTable(
  'lifecycle_runs',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    /** 'deletion' | 'retention' */
    kind: text('kind').notNull(),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull(),
    finishedAt: timestamp('finished_at', { withTimezone: true }).notNull(),
    ok: boolean('ok').notNull(),
    /** Rows or installations handled (numbers only). */
    counts: jsonb('counts').notNull(),
  },
  (t) => [index('lifecycle_runs_kind_finished_idx').on(t.kind, t.finishedAt)],
);

/**
 * Append-only record of every purge (B9). A reinstall clears the tombstone on `installations`, never this; after a
 * backup restore it lists the deletions to re-apply. IDs, dates and counts only: no names or content.
 */
export const installationPurges = pgTable(
  'installation_purges',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    installationId: text('installation_id').notNull(),
    githubInstallationId: bigint('github_installation_id', { mode: 'number' }).notNull(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }).notNull(),
    purgedAt: timestamp('purged_at', { withTimezone: true }).notNull(),
    /** Opaque `repo_…` IDs whose data went with the tenant (mirrors and dead letters are cleaned by them). */
    repoIds: jsonb('repo_ids').notNull(),
    counts: jsonb('counts').notNull(),
  },
  (t) => [index('installation_purges_purged_at_idx').on(t.purgedAt)],
);

/**
 * Published risk weights (B10, ADR 0020), written by `ahal calibration publish` from `ahal-calibration fit` output.
 * Scope 'pooled' (repo_key null) or 'repo' (repo_key = owner/name: benchmark repos have no `repo_…` ID). At most one
 * active row per scope and key. Numbers and repository names only: no source, no labels per PR.
 */
export const calibrationRuns = pgTable(
  'calibration_runs',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    version: text('version').notNull(),
    /** 'pooled' | 'repo' */
    scope: text('scope').notNull(),
    repoKey: text('repo_key'),
    intercept: doublePrecision('intercept').notNull(),
    /** term name → weight. */
    terms: jsonb('terms').notNull(),
    /** Held-out expected calibration error; null when there were too few held-out rows. */
    ece: doublePrecision('ece'),
    /** [lo, hi] bootstrap interval for ece, or null. */
    eceInterval: jsonb('ece_interval'),
    /** Held-out reliability bins: {meanPredicted, observedRate, n}[]. */
    reliability: jsonb('reliability').notNull(),
    fitN: integer('fit_n').notNull(),
    heldOutN: integer('held_out_n').notNull(),
    positives: integer('positives').notNull(),
    /** ece <= 0.05 with a published curve. */
    calibrated: boolean('calibrated').notNull(),
    active: boolean('active').notNull().default(false),
    /** sha256 of the canonical input rows. */
    inputDigest: text('input_digest').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .default(sql`now()`),
  },
  (t) => [
    uniqueIndex('calibration_runs_version_idx').on(t.version),
    uniqueIndex('calibration_runs_active_idx')
      .on(t.scope, sql`coalesce(${t.repoKey}, '')`)
      .where(sql`${t.active}`),
  ],
);
