// The daily outcome sweep (B8, ADR 0018). One worker per interval (a Redis lock elects it):
// 1. enqueues track-outcomes for every open window (re-link, and close those due) and for merged PRs whose window
//    was never opened (a missed enqueue);
// 2. runs the completeness check: windows not closed OVERDUE_GRACE_MS (72 h) after closes_at, and merged PRs with a
//    prediction but no window. It sets ahal_outcome_windows_overdue and logs `alert: outcome_completeness` at error
//    level when any is found (Prometheus alert rules come with B9).
// The normal path closes a window within two sweeps of closes_at + CI_SETTLE_MS (a close attempt that finds history
// behind enqueues mining; the next sweep closes), so the grace is longer than two intervals plus the settle time and
// a healthy window is never reported. Every process ticks hourly and the Redis lock lasts one interval, so a restart
// does not delay the next sweep, and a failure in one tenant does not stop the others.
import {
  liveInstallations,
  outcomeCompleteness,
  windowCandidate,
  windowsToTrack,
  withTenant,
  type DbClient,
} from '@ahal/db';
import type { Logger, OutcomeMetrics } from '@ahal/observability';
import type { Redis } from '@ahal/queues';

export const OUTCOME_SWEEP_LOCK = 'ahal:lock:outcome-sweep';
export const OUTCOME_SWEEP_INTERVAL_MS = 24 * 3_600_000;
/** How often each worker tries the lock. */
export const OUTCOME_SWEEP_TICK_MS = 3_600_000;

export interface OutcomeSweepOptions {
  db: DbClient;
  redis: Redis;
  logger: Logger;
  enqueue(input: {
    repoId: string;
    installationId: number;
    predictionId: string;
    key: string;
  }): Promise<void>;
  metrics?: OutcomeMetrics;
  intervalMs?: number;
  tickMs?: number;
  now?: () => number;
}

export interface OutcomeSweepResult {
  enqueued: number;
  due: number;
  closed: number;
  overdue: {
    tenant: string;
    predictionId: string;
    closesAt: string;
    pendingReason: string | null;
  }[];
  mergedWithoutWindow: { tenant: string; prId: string }[];
  /** Merged PRs with a prediction but no known merge commit (merged before B8): cannot have a window. */
  mergedWithoutMergeSha: number;
  /** Tenants whose sweep failed (logged; the others were swept). */
  failedTenants: string[];
}

/** One sweep, if this process wins the interval's lock (null: another worker swept). */
export async function outcomeSweepOnce(o: OutcomeSweepOptions): Promise<OutcomeSweepResult | null> {
  const intervalMs = o.intervalMs ?? OUTCOME_SWEEP_INTERVAL_MS;
  const won = await o.redis.set(
    OUTCOME_SWEEP_LOCK,
    '1',
    'PX',
    Math.max(intervalMs - 1_000, 1_000),
    'NX',
  );
  if (won !== 'OK') return null;
  const now = new Date((o.now ?? Date.now)());
  const key = `sweep-${now.toISOString().slice(0, 13)}`;
  const result: OutcomeSweepResult = {
    enqueued: 0,
    due: 0,
    closed: 0,
    overdue: [],
    mergedWithoutWindow: [],
    mergedWithoutMergeSha: 0,
    failedTenants: [],
  };
  for (const inst of await liveInstallations(o.db)) {
    try {
      const { open, unopened, completeness } = await withTenant(o.db, inst.id, async (tx) => {
        const t = await windowsToTrack(tx);
        const missed: { predictionId: string; repoId: string }[] = [];
        for (const prId of t.unopened) {
          const c = await windowCandidate(tx, prId);
          if ('predictionId' in c) missed.push({ predictionId: c.predictionId, repoId: c.repoId });
        }
        return { open: t.open, unopened: missed, completeness: await outcomeCompleteness(tx, now) };
      });
      for (const w of [...open, ...unopened]) {
        await o.enqueue({ ...w, installationId: inst.githubInstallationId, key });
        result.enqueued++;
      }
      result.due += completeness.due;
      result.closed += completeness.closed;
      result.overdue.push(...completeness.overdue.map((w) => ({ tenant: inst.id, ...w })));
      result.mergedWithoutWindow.push(
        ...completeness.mergedWithoutWindow.map((prId) => ({ tenant: inst.id, prId })),
      );
      result.mergedWithoutMergeSha += completeness.mergedWithoutMergeSha;
    } catch (e) {
      result.failedTenants.push(inst.id);
      o.logger.error(
        {
          alert: 'outcome_sweep_failed',
          tenant: inst.id,
          err: e instanceof Error ? e.message : String(e),
        },
        'outcome sweep failed for an installation',
      );
    }
  }
  o.metrics?.windowsOverdue.set(result.overdue.length);
  const incomplete = result.overdue.length + result.mergedWithoutWindow.length;
  if (incomplete)
    o.logger.error(
      {
        alert: 'outcome_completeness',
        due: result.due,
        closed: result.closed,
        overdue: result.overdue.slice(0, 50),
        mergedWithoutWindow: result.mergedWithoutWindow.slice(0, 50),
      },
      `outcome completeness: ${incomplete} prediction(s) not linked in time`,
    );
  else
    o.logger.info(
      {
        due: result.due,
        closed: result.closed,
        enqueued: result.enqueued,
        mergedWithoutMergeSha: result.mergedWithoutMergeSha,
      },
      'outcome sweep',
    );
  return result;
}

/** Starts the daily sweep; returns a function that stops it. */
export function startOutcomeSweep(o: OutcomeSweepOptions): () => void {
  const run = () =>
    outcomeSweepOnce(o).catch((e: unknown) =>
      o.logger.error({ err: e instanceof Error ? e.message : String(e) }, 'outcome sweep failed'),
    );
  // Ticks hourly; the lock (one interval) makes it one sweep per interval across all workers and restarts.
  const timer = setInterval(() => void run(), o.tickMs ?? OUTCOME_SWEEP_TICK_MS);
  timer.unref();
  void run();
  return () => clearInterval(timer);
}
