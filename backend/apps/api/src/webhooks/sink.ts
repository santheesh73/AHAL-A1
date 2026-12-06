// Where S01 puts accepted deliveries (B6, ADR 0016): delivery dedupe, the PR's latest head (supersede) and the BullMQ
// queues, all in Redis. The route depends on this interface; tests use an in-memory fake, the int test real Redis.
import {
  advanceLatestHead,
  createQueue,
  readLatestHead,
  type AdvanceResult,
  type LatestHead,
  type Queue,
  type QueueName,
  type Redis,
} from '@ahal/queues';

import type { PlannedJob } from './plan.js';

/** Redeliveries are possible for 3 days; a delivery ID is remembered for 7 (Contract.md S01). */
export const DELIVERY_TTL_S = 7 * 24 * 3600;
export const deliveryKey = (deliveryId: string) => `ahal:delivery:${deliveryId}`;

export interface WebhookSink {
  /** true the first time a delivery ID is seen; false for a duplicate. */
  claimDelivery(deliveryId: string): Promise<boolean>;
  /** Forget a claimed delivery whose jobs could not be enqueued, so its redelivery is handled. */
  releaseDelivery(deliveryId: string): Promise<void>;
  advanceLatest(
    repoId: string,
    prNumber: number,
    head: Pick<LatestHead, 'sha' | 'updatedAt'>,
  ): Promise<AdvanceResult>;
  readLatest(repoId: string, prNumber: number): Promise<LatestHead | null>;
  enqueue(job: PlannedJob): Promise<void>;
  /** Drop a job that has not started (a superseded head). Best effort: an active job sees the latest head itself. */
  removeWaiting(queue: QueueName, jobId: string): Promise<boolean>;
  close(): Promise<void>;
}

export function createRedisWebhookSink(redis: Redis): WebhookSink {
  const queues = new Map<QueueName, Queue>();
  const queueOf = (name: QueueName): Queue => {
    let q = queues.get(name);
    if (!q) {
      q = createQueue(name, redis);
      queues.set(name, q);
    }
    return q;
  };

  return {
    async claimDelivery(deliveryId) {
      return (await redis.set(deliveryKey(deliveryId), '1', 'EX', DELIVERY_TTL_S, 'NX')) === 'OK';
    },
    async releaseDelivery(deliveryId) {
      await redis.del(deliveryKey(deliveryId));
    },
    advanceLatest: (repoId, prNumber, head) => advanceLatestHead(redis, repoId, prNumber, head),
    readLatest: (repoId, prNumber) => readLatestHead(redis, repoId, prNumber),
    async enqueue(job) {
      await queueOf(job.queue).add(job.queue, job.payload, { jobId: job.jobId });
    },
    async removeWaiting(queue, jobId) {
      try {
        return (await queueOf(queue).remove(jobId)) === 1;
      } catch {
        return false; // locked by a worker: the running job checks the latest head before each write
      }
    },
    async close() {
      await Promise.all([...queues.values()].map((q) => q.close()));
    },
  };
}
