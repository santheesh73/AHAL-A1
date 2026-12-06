// Shared `public` schema (plan §6): installations, users, audit_log.
// Per-tenant tables (repos, commits, graph_snapshots, …) live in one schema per installation (B2/B6).
import { sql } from 'drizzle-orm';
import { bigint, bigserial, index, pgTable, text, timestamp } from 'drizzle-orm/pg-core';

export const installations = pgTable('installations', {
  /** inst_… */
  id: text('id').primaryKey(),
  githubInstallationId: bigint('github_installation_id', { mode: 'number' }).notNull().unique(),
  accountLogin: text('account_login').notNull(),
  plan: text('plan').notNull().default('free'),
  createdAt: timestamp('created_at', { withTimezone: true })
    .notNull()
    .default(sql`now()`),
  /** Set when the App is uninstalled; data deletion follows within 30 days (B9). */
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
  /** When the tenant's data must be deleted (deleted_at + 30 days); the deletion job is B9. */
  deletionDueAt: timestamp('deletion_due_at', { withTimezone: true }),
  /** Set while the installation is suspended on GitHub: no analysis runs. */
  suspendedAt: timestamp('suspended_at', { withTimezone: true }),
});

export const users = pgTable('users', {
  /** usr_… */
  id: text('id').primaryKey(),
  githubUserId: bigint('github_user_id', { mode: 'number' }).notNull().unique(),
  login: text('login').notNull(),
  avatarUrl: text('avatar_url').notNull(),
});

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
