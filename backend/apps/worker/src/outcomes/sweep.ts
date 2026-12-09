// The daily outcome sweep (B8, ADR 0018). One worker per interval (a Redis lock elects it):
// 1. enqueues track-outcomes for every open window (re-link, and close those due) and for merged PRs whose window
//    was never opened (a missed enqueue);
// 2. runs the completeness check: windows not closed 24 h after closes_at, and merged PRs with a prediction but no
//    window. It sets ahal_outcome_windows_overdue and logs `alert: outcome_completeness` at error level when any is
//    found (Prometheus alert rules come with B9).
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
  };
  for (const inst of await liveInstallations(o.db)) {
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
      { due: result.due, closed: result.closed, enqueued: result.enqueued },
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
  const timer = setInterval(() => void run(), o.intervalMs ?? OUTCOME_SWEEP_INTERVAL_MS);
  timer.unref();
  void run();
  return () => clearInterval(timer);
}
