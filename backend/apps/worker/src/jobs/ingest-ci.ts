// 'ingest-ci' processor (B8, ADR 0018): stores a completed GitHub Actions run (jobs and JUnit test cases) when it is on
// the default branch or on a PR head AHAL analysed. GitHub 5xx and rate limits retry (BullMQ backoff); 404/410 and
// other client errors are recorded in the result and not retried.
import type { Job } from 'bullmq';

import { installationIdFor } from '@ahal/db';
import { GitHubApiError, isRetryable } from '@ahal/github';
import type { Logger } from '@ahal/observability';
import { ingestWorkflowRun, type IngestDeps, type IngestResult } from '@ahal/outcomes';
import { JOB_PAYLOADS, type JobPayload } from '@ahal/queues';

import { stubProcessor } from './stub.js';

export type IngestCiDeps = IngestDeps;

export type IngestCiResult = IngestResult | { status: 'failed'; detail: string };

export const ingestCiProcessor =
  (deps: IngestCiDeps) =>
  (logger: Logger) =>
  async (job: Job<JobPayload<'ingest-ci'>>): Promise<IngestCiResult> => {
    const { repoId, installationId, workflowRunId } = JOB_PAYLOADS['ingest-ci'].parse(job.data);
    const log = logger.child({ queue: 'ingest-ci', jobId: job.id, repoId, workflowRunId });
    const tenant = await installationIdFor(deps.db, installationId);
    // Delivered before installation.created was processed (retried), or after uninstall (dropped at the last try).
    if (!tenant) {
      if (job.attemptsMade + 1 < (job.opts.attempts ?? 1))
        throw new Error(`installation ${installationId} is not registered`);
      return { status: 'unknown_repo', detail: 'installation not registered' };
    }
    try {
      const result = await ingestWorkflowRun(deps, {
        tenant,
        repoId,
        installationId,
        workflowRunId,
      });
      log.info(result, 'workflow run ingested');
      return result;
    } catch (e) {
      if (isRetryable(e) && job.attemptsMade + 1 < (job.opts.attempts ?? 1)) throw e;
      const detail = e instanceof GitHubApiError ? `GitHub answered ${e.status}` : 'ingest failed';
      log.error({ err: e instanceof Error ? e.message : String(e) }, 'workflow run not ingested');
      if (!(e instanceof GitHubApiError)) throw e;
      return { status: 'failed', detail };
    }
  };

/** Without the GitHub App configuration the queue stays a placeholder. */
export const processIngestCi = stubProcessor('ingest-ci');
