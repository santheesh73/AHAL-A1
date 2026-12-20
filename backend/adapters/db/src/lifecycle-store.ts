// Data lifecycle (B9, ADR 0019): deleting an uninstalled installation's data, and retention inside live tenants.
//
// Deletion: 30 days after uninstall (DELETION_GRACE_DAYS), or at once on an operator request (`ahal data delete`).
// The tenant schema is dropped, the installation's public rows (object index, audit entries about its repositories)
// are deleted, and the installation row is kept as a tombstone: IDs, dates and row counts only.
//
// Retention (per live tenant, daily): graphs, CI data and uploaded coverage (B11) 12 months; predictions, their analyses, dismissals and
// outcome windows 24 months. Mined history (commits, bug links, co-change) is derived from the repository's own git
// history and is kept while the App is installed.
import type pg from 'pg';

import { tenantSchemaName, type DbClient } from './client.js';
import { withTenant } from './tenant.js';

export const RETENTION = {
  /** graph_snapshots (+ symbols, edges), prediction_graphs, ci_runs (+ ci_jobs, ci_tests), coverage_uploads (+ entries). */
  graphsAndCiMonths: 12,
  /** predictions, analyses, dismissals, outcome_windows (+ outcomes). */
  predictionsMonths: 24,
} as const;

/** Rows deleted per statement batch: keeps locks and WAL bursts short. */
const BATCH = 5_000;
/** A snapshot cascades to all its symbols and edges (up to ~10^5 rows each), so snapshots go a few at a time. */
const SNAPSHOT_BATCH = 20;
/** A coverage upload cascades to up to 200 000 entries: one upload per transaction. */
const COVERAGE_BATCH = 1;

/** The login a purged installation's row keeps (the real one is customer data). */
export const PURGED_LOGIN = '[deleted]';

export interface Tombstone {
  installationId: string;
  githubInstallationId: number;
  deletedAt: string;
  purgedAt: string;
  /** Rows deleted per table (tenant tables by name; public ones prefixed `public.`). */
  counts: Record<string, number>;
  /** The tenant's `repo_…` IDs, sorted: callers remove their mirrors and dead letters. */
  repoIds: string[];
}

async function inTransaction<T>(
  client: DbClient,
  fn: (tx: pg.PoolClient) => Promise<T>,
): Promise<T> {
  const tx = await client.pool.connect();
  try {
    await tx.query('BEGIN');
    const result = await fn(tx);
    await tx.query('COMMIT');
    return result;
  } catch (error) {
    await tx.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    tx.release();
  }
}

/** Uninstalled installations whose deletion is due and not done yet, oldest due first. */
export async function dueDeletions(
  client: DbClient,
  now: Date,
): Promise<{ id: string; githubInstallationId: number }[]> {
  const { rows } = await client.pool.query<{ id: string; github_installation_id: string }>(
    `SELECT id, github_installation_id FROM installations
     WHERE deleted_at IS NOT NULL AND purged_at IS NULL AND deletion_due_at <= $1
     ORDER BY deletion_due_at, id`,
    [now],
  );
  return rows.map((r) => ({ id: r.id, githubInstallationId: Number(r.github_installation_id) }));
}

export interface InstallationLifecycle {
  id: string;
  githubInstallationId: number;
  deletedAt: Date | null;
  deletionDueAt: Date | null;
  purgedAt: Date | null;
}

/** By tenant ID (`inst_…`) or GitHub installation ID. */
export async function findInstallation(
  client: DbClient,
  ref: string,
): Promise<InstallationLifecycle | null> {
  const byGithub = /^\d+$/.test(ref);
  const { rows } = await client.pool.query<{
    id: string;
    github_installation_id: string;
    deleted_at: Date | null;
    deletion_due_at: Date | null;
    purged_at: Date | null;
  }>(
    `SELECT id, github_installation_id, deleted_at, deletion_due_at, purged_at FROM installations
     WHERE ${byGithub ? 'github_installation_id = $1::bigint' : 'id = $1'}`,
    [ref],
  );
  const r = rows[0];
  return r
    ? {
        id: r.id,
        githubInstallationId: Number(r.github_installation_id),
        deletedAt: r.deleted_at,
        deletionDueAt: r.deletion_due_at,
        purgedAt: r.purged_at,
      }
    : null;
}

/**
 * An operator's deletion request: the installation stops being served (if it still was) and its deletion is due
 * now. Returns false when it was already purged.
 */
export async function requestDeletion(
  client: DbClient,
  installationId: string,
  now: Date,
): Promise<boolean> {
  const { rowCount } = await client.pool.query(
    `UPDATE installations SET deleted_at = COALESCE(deleted_at, $2), deletion_due_at = $2
     WHERE id = $1 AND purged_at IS NULL`,
    [installationId, now],
  );
  return (rowCount ?? 0) > 0;
}

/**
 * Deletes an installation's data, in one transaction, if it is still uninstalled and due at `now`: a reinstall that
 * got the row first wins (the row is locked and re-checked), and one that comes after finds a fresh schema created by
 * `registerInstallation`. Returns the tombstone, or null when nothing was due.
 */
export async function purgeInstallation(
  client: DbClient,
  installationId: string,
  now: Date,
): Promise<Tombstone | null> {
  const schema = tenantSchemaName(installationId); // validates the ID before any SQL
  return inTransaction(client, async (tx) => {
    const { rows } = await tx.query<{
      github_installation_id: string;
      deleted_at: Date;
    }>(
      `SELECT github_installation_id, deleted_at FROM installations
       WHERE id = $1 AND deleted_at IS NOT NULL AND purged_at IS NULL AND deletion_due_at <= $2
       FOR UPDATE`,
      [installationId, now],
    );
    const inst = rows[0];
    if (!inst) return null;

    const counts: Record<string, number> = {};
    const exists = await tx.query('SELECT 1 FROM pg_namespace WHERE nspname = $1', [schema]);
    let repoIds: string[] = [];
    if (exists.rowCount) {
      const tables = await tx.query<{ table_name: string }>(
        `SELECT table_name FROM information_schema.tables
         WHERE table_schema = $1 AND table_type = 'BASE TABLE' ORDER BY table_name`,
        [schema],
      );
      for (const { table_name } of tables.rows) {
        if (table_name === 'tenant_migrations') continue;
        const c = await tx.query<{ n: string }>(
          `SELECT count(*) AS n FROM "${schema}"."${table_name.replace(/"/g, '""')}"`,
        );
        counts[table_name] = Number(c.rows[0]!.n);
      }
      if (tables.rows.some((t) => t.table_name === 'repos'))
        repoIds = (await tx.query<{ id: string }>(`SELECT id FROM "${schema}".repos`)).rows.map(
          (r) => r.id,
        );
      await tx.query(`DROP SCHEMA "${schema}" CASCADE`);
    }
    const objects = await tx.query('DELETE FROM object_index WHERE installation_id = $1', [
      installationId,
    ]);
    counts['public.object_index'] = objects.rowCount ?? 0;
    // Audit entries about its repositories: targets are `repo_…` or `repo_…/check/…`.
    const audit = repoIds.length
      ? await tx.query(
          `DELETE FROM audit_log WHERE target = ANY($1::text[])
             OR split_part(target, '/', 1) = ANY($1::text[])`,
          [repoIds],
        )
      : { rowCount: 0 };
    counts['public.audit_log'] = audit.rowCount ?? 0;
    const sorted = Object.fromEntries(Object.entries(counts).sort(([a], [b]) => (a < b ? -1 : 1)));
    await tx.query(
      `UPDATE installations SET account_login = $2, account_type = NULL, purged_at = $3, purge_counts = $4
       WHERE id = $1`,
      [installationId, PURGED_LOGIN, now, JSON.stringify(sorted)],
    );
    repoIds.sort();
    await tx.query(
      `INSERT INTO installation_purges
         (installation_id, github_installation_id, deleted_at, purged_at, repo_ids, counts)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        installationId,
        inst.github_installation_id,
        inst.deleted_at,
        now,
        JSON.stringify(repoIds),
        JSON.stringify(sorted),
      ],
    );
    return {
      installationId,
      githubInstallationId: Number(inst.github_installation_id),
      deletedAt: inst.deleted_at.toISOString(),
      purgedAt: now.toISOString(),
      counts: sorted,
      repoIds,
    };
  });
}

/**
 * Runs a `… LIMIT $n` delete until it deletes nothing; returns the total. Each statement selects from the table it
 * deletes from, so a batch never re-selects rows that are already gone; running to zero also lets a snapshot whose
 * last delta was just deleted go in the next round.
 */
/**
 * Deletes in batches of `batch`, each batch in its own tenant transaction: locks and WAL stay small however much a
 * tenant has to lose. Callers order the statements children-first, so a run cut short leaves a consistent state that
 * the next run continues from.
 */
async function deleteBatched(
  client: DbClient,
  installationId: string,
  sql: string,
  params: unknown[],
  batch = BATCH,
): Promise<number> {
  let total = 0;
  for (;;) {
    const n = await withTenant(
      client,
      installationId,
      async (tx) => (await tx.query(sql, [...params, batch])).rowCount ?? 0,
    );
    total += n;
    if (n === 0) return total;
  }
}

const monthsBefore = (now: Date, months: number) => {
  const d = new Date(now);
  d.setUTCMonth(d.getUTCMonth() - months);
  return d;
};

/**
 * Retention for one live tenant at `now`. Returns rows deleted per table (only tables that lost rows). Every batch
 * commits on its own (see `deleteBatched`), so a long tenant never holds one big lock.
 */
export async function applyRetention(
  client: DbClient,
  installationId: string,
  now: Date,
): Promise<Record<string, number>> {
  const graphsCutoff = monthsBefore(now, RETENTION.graphsAndCiMonths);
  const predictionsCutoff = monthsBefore(now, RETENTION.predictionsMonths);
  const counts: Record<string, number> = {};
  const add = (table: string, n: number) => {
    if (n > 0) counts[table] = (counts[table] ?? 0) + n;
  };

  // 24 months: predictions and everything hanging off them (and their public object-index entries).
  {
    const old = `SELECT id FROM predictions WHERE created_at < $1`;
    add(
      'public.object_index',
      await deleteBatched(
        client,
        installationId,
        `DELETE FROM public.object_index WHERE id IN (
           SELECT o.id FROM public.object_index o
           WHERE o.id IN (SELECT id FROM dismissals WHERE prediction_id IN (${old}))
              OR o.id IN (${old})
           LIMIT $2)`,
        [predictionsCutoff],
      ),
    );
    add(
      'dismissals',
      await deleteBatched(
        client,
        installationId,
        `DELETE FROM dismissals WHERE id IN (SELECT id FROM dismissals WHERE prediction_id IN (${old}) LIMIT $2)`,
        [predictionsCutoff],
      ),
    );
    add(
      'outcome_windows',
      await deleteBatched(
        client,
        installationId,
        `DELETE FROM outcome_windows WHERE prediction_id IN (
           SELECT prediction_id FROM outcome_windows WHERE prediction_id IN (${old}) LIMIT $2)`,
        [predictionsCutoff],
      ),
    );
    add(
      'prediction_graphs',
      await deleteBatched(
        client,
        installationId,
        `DELETE FROM prediction_graphs WHERE prediction_id IN (
           SELECT prediction_id FROM prediction_graphs WHERE prediction_id IN (${old}) LIMIT $2)`,
        [predictionsCutoff],
      ),
    );
    add(
      'analyses',
      await deleteBatched(
        client,
        installationId,
        `DELETE FROM analyses WHERE id IN (
           SELECT id FROM analyses WHERE created_at < $1 OR prediction_id IN (${old}) LIMIT $2)`,
        [predictionsCutoff],
      ),
    );
    add(
      'predictions',
      await deleteBatched(
        client,
        installationId,
        `DELETE FROM predictions WHERE id IN (${old} LIMIT $2)`,
        [predictionsCutoff],
      ),
    );
  }

  // 12 months: graph payloads, snapshots (never one a newer delta still builds on) and CI data.
  {
    add(
      'prediction_graphs',
      await deleteBatched(
        client,
        installationId,
        `DELETE FROM prediction_graphs WHERE prediction_id IN (
           SELECT g.prediction_id FROM prediction_graphs g JOIN predictions p ON p.id = g.prediction_id
           WHERE p.created_at < $1 LIMIT $2)`,
        [graphsCutoff],
      ),
    );
    add(
      'graph_snapshots',
      await deleteBatched(
        client,
        installationId,
        `DELETE FROM graph_snapshots WHERE id IN (
           SELECT s.id FROM graph_snapshots s
           WHERE s.created_at < $1
             AND NOT EXISTS (SELECT 1 FROM graph_snapshots c WHERE c.base_snapshot_id = s.id)
           LIMIT $2)`,
        [graphsCutoff],
        SNAPSHOT_BATCH,
      ),
    );
    add(
      'ci_runs',
      await deleteBatched(
        client,
        installationId,
        `DELETE FROM ci_runs WHERE id IN (
           SELECT id FROM ci_runs WHERE COALESCE(completed_at, ingested_at) < $1 LIMIT $2)`,
        [graphsCutoff],
      ),
    );
    add(
      'coverage_uploads',
      await deleteBatched(
        client,
        installationId,
        `DELETE FROM coverage_uploads WHERE id IN (
           SELECT id FROM coverage_uploads WHERE uploaded_at < $1 LIMIT $2)`,
        [graphsCutoff],
        COVERAGE_BATCH,
      ),
    );
  }
  return counts;
}

export interface LifecycleRun {
  kind: 'deletion' | 'retention';
  startedAt: Date;
  finishedAt: Date;
  ok: boolean;
  counts: Record<string, number>;
}

export async function recordLifecycleRun(client: DbClient, run: LifecycleRun): Promise<void> {
  await client.pool.query(
    `INSERT INTO lifecycle_runs (kind, started_at, finished_at, ok, counts) VALUES ($1, $2, $3, $4, $5)`,
    [run.kind, run.startedAt, run.finishedAt, run.ok, JSON.stringify(run.counts)],
  );
}

/** When the last successful run of `kind` finished, or null. */
export async function lastLifecycleSuccess(
  client: DbClient,
  kind: LifecycleRun['kind'],
): Promise<Date | null> {
  const { rows } = await client.pool.query<{ at: Date | null }>(
    'SELECT max(finished_at) AS at FROM lifecycle_runs WHERE kind = $1 AND ok',
    [kind],
  );
  return rows[0]?.at ?? null;
}

/**
 * Repository IDs whose local mirrors must go (every worker prunes its own disk): repositories of purged
 * installations and of uninstalled ones awaiting their purge, minus any repository a live installation has (IDs
 * derive from GitHub's, so a reinstall reuses them). Sorted.
 */
export async function retiredRepoIds(client: DbClient): Promise<string[]> {
  const reposOf = async (installationId: string): Promise<string[]> => {
    const schema = tenantSchemaName(installationId);
    const exists = await client.pool.query('SELECT 1 FROM pg_namespace WHERE nspname = $1', [
      schema,
    ]);
    if (!exists.rowCount) return [];
    return (await client.pool.query<{ id: string }>(`SELECT id FROM "${schema}".repos`)).rows.map(
      (r) => r.id,
    );
  };
  const retired = new Set(
    (
      await client.pool.query<{ id: string }>(
        'SELECT DISTINCT jsonb_array_elements_text(repo_ids) AS id FROM installation_purges',
      )
    ).rows.map((r) => r.id),
  );
  const uninstalled = await client.pool.query<{ id: string }>(
    'SELECT id FROM installations WHERE deleted_at IS NOT NULL AND purged_at IS NULL',
  );
  for (const { id } of uninstalled.rows) for (const r of await reposOf(id)) retired.add(r);
  const live = await client.pool.query<{ id: string }>(
    'SELECT id FROM installations WHERE deleted_at IS NULL',
  );
  for (const { id } of live.rows) for (const r of await reposOf(id)) retired.delete(r);
  return [...retired].sort();
}
