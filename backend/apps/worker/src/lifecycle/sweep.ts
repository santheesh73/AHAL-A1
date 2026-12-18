// The daily data-lifecycle sweep (B9, ADR 0019). One worker per interval (a Redis lock elects it):
// 1. purges every uninstalled installation whose deletion is due (30 days after uninstall, or at once after an
//    operator's `ahal data delete`), and tells the DeletionNotifier (the default only logs: no email service);
// 2. applies retention in every live tenant (graphs and CI 12 months, predictions and outcomes 24 months).
// Each installation runs in its own try/catch: a failure logs `alert: lifecycle_failed` and the others go on. A run
// is recorded in lifecycle_runs (ok = no installation failed); ahal_lifecycle_last_success_timestamp_seconds feeds
// the RetentionOrDeletionStale alert. A purge also drops the installation's dead letters. Mirrors live on each
// worker's own disk, so every worker prunes its retired mirrors on every tick, lock or no lock.
import {
  applyRetention,
  dueDeletions,
  lastLifecycleSuccess,
  liveInstallations,
  purgeInstallation,
  recordLifecycleRun,
  retiredRepoIds,
  type DbClient,
  type Tombstone,
} from '@ahal/db';
import type { Logger, WorkerMetrics } from '@ahal/observability';
import { dropDeadLettersFor, type DeadLetter, type Queue, type Redis } from '@ahal/queues';

export const LIFECYCLE_SWEEP_LOCK = 'ahal:lock:lifecycle-sweep';
export const LIFECYCLE_SWEEP_INTERVAL_MS = 24 * 3_600_000;
/** How often each worker tries the lock. */
export const LIFECYCLE_SWEEP_TICK_MS = 3_600_000;

/** Told once per purged installation. The default logs `deletion_confirmation`. */
export interface DeletionNotifier {
  purged(tombstone: Tombstone): Promise<void>;
}

export function loggingNotifier(logger: Logger): DeletionNotifier {
  return {
    purged: (t) => {
      logger.info(
        {
          event: 'deletion_confirmation',
          installationId: t.installationId,
          githubInstallationId: t.githubInstallationId,
          purgedAt: t.purgedAt,
          counts: t.counts,
        },
        'installation data deleted',
      );
      return Promise.resolve();
    },
  };
}

export interface LifecycleSweepOptions {
  db: DbClient;
  redis: Redis;
  logger: Logger;
  notifier?: DeletionNotifier;
  /** This worker's repository mirrors (pruned on every tick). */
  mirrors?: { remove(repoId: string): Promise<void> };
  /** The dead-letter queue: a purge drops the installation's entries. */
  deadLetters?: Queue<DeadLetter>;
  metrics?: Pick<
    WorkerMetrics,
    'retentionRowsDeleted' | 'installationsPurged' | 'lifecycleLastSuccess'
  >;
  intervalMs?: number;
  tickMs?: number;
  now?: () => number;
}

export interface LifecycleSweepResult {
  purged: Tombstone[];
  /** Rows deleted by retention per table, over all tenants. */
  retained: Record<string, number>;
  failed: { installationId: string; kind: 'deletion' | 'retention' }[];
}

function fail(
  o: LifecycleSweepOptions,
  result: LifecycleSweepResult,
  installationId: string,
  kind: 'deletion' | 'retention',
  e: unknown,
) {
  result.failed.push({ installationId, kind });
  o.logger.error(
    {
      alert: 'lifecycle_failed',
      kind,
      tenant: installationId,
      err: e instanceof Error ? e.message : String(e),
    },
    `${kind} failed for an installation`,
  );
}

/** One sweep, if this process wins the interval's lock (null: another worker swept). */
export async function lifecycleSweepOnce(
  o: LifecycleSweepOptions,
): Promise<LifecycleSweepResult | null> {
  const intervalMs = o.intervalMs ?? LIFECYCLE_SWEEP_INTERVAL_MS;
  const won = await o.redis.set(
    LIFECYCLE_SWEEP_LOCK,
    '1',
    'PX',
    Math.max(intervalMs - 1_000, 1_000),
    'NX',
  );
  if (won !== 'OK') return null;
  try {
    return await sweep(o);
  } catch (e) {
    // A database blip must not leave the lock for the rest of the day: the next hourly tick tries again.
    await o.redis.del(LIFECYCLE_SWEEP_LOCK).catch(() => undefined);
    throw e;
  }
}

/** Everything a purge leaves outside Postgres: dead letters and confirmation. Never fails the purge itself. */
export async function afterPurge(o: LifecycleSweepOptions, tombstone: Tombstone): Promise<void> {
  const notifier = o.notifier ?? loggingNotifier(o.logger);
  try {
    if (o.deadLetters) await dropDeadLettersFor(o.deadLetters, tombstone.githubInstallationId);
  } catch (e) {
    o.logger.warn(
      { tenant: tombstone.installationId, err: e instanceof Error ? e.message : String(e) },
      'dead letters of a purged installation not dropped (ahal dlq list; drop them by hand)',
    );
  }
  try {
    await notifier.purged(tombstone);
  } catch (e) {
    o.logger.warn(
      { tenant: tombstone.installationId, err: e instanceof Error ? e.message : String(e) },
      'deletion confirmation not sent (the purge itself is committed)',
    );
  }
}

/** Removes this worker's mirrors of retired repositories (purged or uninstalled). Returns how many were removed. */
export async function pruneMirrors(o: LifecycleSweepOptions): Promise<number> {
  if (!o.mirrors) return 0;
  const ids = await retiredRepoIds(o.db);
  for (const id of ids) await o.mirrors.remove(id);
  return ids.length;
}

async function sweep(o: LifecycleSweepOptions): Promise<LifecycleSweepResult> {
  const clock = o.now ?? Date.now;
  const result: LifecycleSweepResult = { purged: [], retained: {}, failed: [] };

  // 1. Deletion.
  const deletionStarted = new Date(clock());
  for (const inst of await dueDeletions(o.db, deletionStarted)) {
    try {
      const tombstone = await purgeInstallation(o.db, inst.id, deletionStarted);
      if (!tombstone) continue; // reinstalled meanwhile
      result.purged.push(tombstone);
      o.metrics?.installationsPurged.inc();
      await afterPurge(o, tombstone);
    } catch (e) {
      fail(o, result, inst.id, 'deletion', e);
    }
  }
  await finish(o, 'deletion', deletionStarted, clock, result, {
    purged: result.purged.length,
  });

  // 2. Retention.
  const retentionStarted = new Date(clock());
  for (const inst of await liveInstallations(o.db)) {
    try {
      const counts = await applyRetention(o.db, inst.id, retentionStarted);
      for (const [table, n] of Object.entries(counts)) {
        result.retained[table] = (result.retained[table] ?? 0) + n;
        o.metrics?.retentionRowsDeleted.inc({ table }, n);
      }
    } catch (e) {
      fail(o, result, inst.id, 'retention', e);
    }
  }
  await finish(o, 'retention', retentionStarted, clock, result, result.retained);

  o.logger.info(
    { purged: result.purged.length, retained: result.retained, failed: result.failed.length },
    'lifecycle sweep',
  );
  return result;
}

async function finish(
  o: LifecycleSweepOptions,
  kind: 'deletion' | 'retention',
  startedAt: Date,
  clock: () => number,
  result: LifecycleSweepResult,
  counts: Record<string, number>,
) {
  const finishedAt = new Date(clock());
  const ok = !result.failed.some((f) => f.kind === kind);
  await recordLifecycleRun(o.db, { kind, startedAt, finishedAt, ok, counts });
  if (ok) o.metrics?.lifecycleLastSuccess.set({ kind }, finishedAt.getTime() / 1000);
}

/**
 * Sets the last-success gauge from lifecycle_runs, so a restarted worker (or one that never wins the lock) still
 * reports when the last run succeeded and the staleness alert does not depend on which process swept.
 */
export async function seedLifecycleGauge(o: LifecycleSweepOptions): Promise<void> {
  if (!o.metrics) return;
  for (const kind of ['deletion', 'retention'] as const) {
    const at = await lastLifecycleSuccess(o.db, kind);
    if (at) o.metrics.lifecycleLastSuccess.set({ kind }, at.getTime() / 1000);
  }
}

/** Starts the daily sweep; returns a function that stops it. */
export function startLifecycleSweep(o: LifecycleSweepOptions): () => void {
  const run = async () => {
    await pruneMirrors(o).catch((e: unknown) =>
      o.logger.warn(
        { err: e instanceof Error ? e.message : String(e) },
        'retired mirrors not pruned (next tick retries)',
      ),
    );
    await lifecycleSweepOnce(o).catch((e: unknown) =>
      o.logger.error(
        { alert: 'lifecycle_failed', err: e instanceof Error ? e.message : String(e) },
        'lifecycle sweep failed',
      ),
    );
  };
  const timer = setInterval(() => void run(), o.tickMs ?? LIFECYCLE_SWEEP_TICK_MS);
  timer.unref();
  void seedLifecycleGauge(o)
    .catch((e: unknown) =>
      o.logger.warn(
        { err: e instanceof Error ? e.message : String(e) },
        'could not read the last lifecycle run',
      ),
    )
    .then(run);
  return () => clearInterval(timer);
}
