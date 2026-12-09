// 'track-outcomes' processor (B8, ADR 0018): opens a merged PR's outcome window and re-links its outcomes; closes it
// when due and the mined history is complete. When history is behind GitHub's default branch, history mining up to
// the branch head is enqueued so the window can close on the next run.
import type { Job } from 'bullmq';

import { installationIdFor } from '@ahal/db';
import type { Logger, OutcomeMetrics } from '@ahal/observability';
import { trackOutcomes, type TrackDeps, type TrackResult } from '@ahal/outcomes';
import { JOB_PAYLOADS, type JobPayload } from '@ahal/queues';

import { stubProcessor } from './stub.js';

export interface TrackOutcomesDeps extends TrackDeps {
  metrics?: OutcomeMetrics;
  /** Enqueue incremental history mining (B3) up to a commit. */
  enqueueMineHistory?(input: {
    repoId: string;
    installationId: number;
    untilSha: string;
  }): Promise<void>;
}

export const trackOutcomesProcessor =
  (deps: TrackOutcomesDeps) =>
  (logger: Logger) =>
  async (job: Job<JobPayload<'track-outcomes'>>): Promise<TrackResult> => {
    const { repoId, installationId, predictionId } = JOB_PAYLOADS['track-outcomes'].parse(job.data);
    const log = logger.child({ queue: 'track-outcomes', jobId: job.id, repoId, predictionId });
    const tenant = await installationIdFor(deps.db, installationId);
    if (!tenant) throw new Error(`installation ${installationId} is not registered`);
    // Errors retry with backoff; the daily sweep runs every open window again anyway.
    const result = await trackOutcomes(deps, { tenant, installationId, predictionId });
    if (result.status === 'closed') deps.metrics?.windowsClosed.inc();
    if (result.status === 'pending' && result.mineUntil && deps.enqueueMineHistory)
      await deps.enqueueMineHistory({ repoId, installationId, untilSha: result.mineUntil });
    log.info(result, 'outcomes tracked');
    return result;
  };

/** Without the GitHub App configuration the queue stays a placeholder. */
export const processTrackOutcomes = stubProcessor('track-outcomes');
