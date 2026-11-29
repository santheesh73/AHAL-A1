import type { Job } from 'bullmq';

import type { Logger } from '@ahal/observability';
import { JOB_PAYLOADS, QUEUE_MILESTONES, type JobPayload, type QueueName } from '@ahal/queues';

export interface StubResult {
  status: 'stub';
  queue: QueueName;
  milestone: string;
}

/** Validates the payload, logs that the queue is a placeholder, and completes. */
export const stubProcessor =
  <N extends QueueName>(queue: N) =>
  (logger: Logger) =>
  // eslint-disable-next-line @typescript-eslint/require-await -- async so validation errors reject, not throw
  async (job: Job<JobPayload<N>>): Promise<StubResult> => {
    JOB_PAYLOADS[queue].parse(job.data);
    const milestone = QUEUE_MILESTONES[queue];
    logger.info({ queue, jobId: job.id }, `${queue} job received — implemented in ${milestone}`);
    return { status: 'stub', queue, milestone };
  };
