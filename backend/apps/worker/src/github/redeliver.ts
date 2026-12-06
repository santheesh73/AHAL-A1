// The webhook redelivery sweep (B6, ADR 0016). GitHub does not retry a failed delivery on its own, and S01 answers 503
// when the queue is down, so every few minutes one worker (a Redis lock elects it) asks GitHub to redeliver the
// App's recent deliveries that failed server-side. Redeliveries keep their GUID, so S01 dedupes any already handled.
import { DEFAULT_REDELIVERY, redeliverFailed, type GitHubAppClient } from '@ahal/github';
import type { Logger } from '@ahal/observability';
import type { Redis } from '@ahal/queues';

export const REDELIVERY_LOCK = 'ahal:lock:redeliver';

export interface RedeliverySweepOptions {
  client: Pick<GitHubAppClient, 'appPage' | 'appRequest'>;
  redis: Redis;
  logger: Logger;
  /** Default 5 minutes. */
  intervalMs?: number;
  now?: () => number;
}

/** One sweep, if this process wins the interval's lock. Returns the redelivered IDs (null: another worker swept). */
export async function sweepOnce(options: RedeliverySweepOptions): Promise<number[] | null> {
  const intervalMs = options.intervalMs ?? 5 * 60_000;
  const won = await options.redis.set(
    REDELIVERY_LOCK,
    '1',
    'PX',
    Math.max(intervalMs - 1_000, 1_000),
    'NX',
  );
  if (won !== 'OK') return null;
  const ids = await redeliverFailed(options.client, {
    ...DEFAULT_REDELIVERY,
    now: (options.now ?? Date.now)(),
  });
  if (ids.length) options.logger.warn({ deliveries: ids }, 'failed webhook deliveries redelivered');
  return ids;
}

/** Starts the periodic sweep; returns a function that stops it. */
export function startRedeliverySweep(options: RedeliverySweepOptions): () => void {
  const run = () =>
    sweepOnce(options).catch((e: unknown) =>
      options.logger.error(
        { err: e instanceof Error ? e.message : String(e) },
        'redelivery sweep failed',
      ),
    );
  const timer = setInterval(() => void run(), options.intervalMs ?? 5 * 60_000);
  timer.unref();
  void run();
  return () => clearInterval(timer);
}
