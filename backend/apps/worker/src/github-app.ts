// Builds the GitHub App pipeline's dependencies (B6): database, App client, mirrors and the producer queue for
// backfills. main.ts uses it with the environment; the local E2E harness with a fake GitHub and local remotes.
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createDb, setBackfillState, withTenant, type DbClient } from '@ahal/db';
import {
  createActionsSource,
  createGitHubAdapter,
  createGitHubAppClient,
  type GitHubAdapter,
  type GitHubAppClient,
} from '@ahal/github';
import { createWorkerMetrics, type OutcomeMetrics, type WorkerMetrics } from '@ahal/observability';
import { createQueue, type Redis } from '@ahal/queues';

import { mirrorCheckout } from './github/checkout.js';
import { createMirrors, gitRemoteFor, type MirrorRepo, type Mirrors } from './github/mirror.js';
import type { AnalyzePrDeps } from './jobs/analyze-pr.js';
import type { GithubSyncDeps } from './jobs/github-sync.js';
import type { HistoryDeps } from './jobs/history.js';
import type { AppDeps } from './workers.js';

export interface GithubAppOptions {
  databaseUrl: string;
  appId: string;
  privateKey: string;
  apiUrl: string;
  /** Mirror root; default `<os tmp>/ahal`. */
  workdir?: string;
  /** Producer connection for the backfill queue (the workers' shared connection). */
  connection: Redis;
  /** Override of the clone URL (local bare repositories in the E2E harness); also skips token auth. */
  remoteUrl?: (fullName: string) => string;
  /** Analysis knobs (tests: `scip: false`). */
  analyze?: Pick<
    AnalyzePrDeps,
    'scip' | 'baseCacheSize' | 'dashboardUrl' | 'now' | 'deadlineMs' | 'maxSourceBytes' | 'llm'
  >;
  fetch?: typeof fetch;
  /** The outcome tracker's clock (tests advance it past a window's 14 days). */
  outcomesNow?: () => number;
  /** Told when Postgres closes a connection; the pool replaces it. */
  onConnectionError?: (error: Error) => void;
  /** The worker's metrics (B9); default a registry of its own. */
  metrics?: WorkerMetrics;
}

export interface GithubApp {
  app: AppDeps;
  history: HistoryDeps;
  db: DbClient;
  github: GitHubAdapter;
  /** The App client (the redelivery sweep calls App endpoints). */
  client: GitHubAppClient;
  mirrors: Mirrors;
  /** Enqueues track-outcomes (merge events and the daily outcome sweep). */
  enqueueTrackOutcomes: NonNullable<GithubSyncDeps['enqueueTrackOutcomes']>;
  outcomeMetrics: OutcomeMetrics;
  metrics: WorkerMetrics;
  close(): Promise<void>;
}

export function createGithubApp(options: GithubAppOptions): GithubApp {
  const db = createDb(options.databaseUrl, {
    // Retention and history run long statements, so only an abandoned transaction is cut off.
    idleInTransactionTimeoutMs: 5 * 60_000,
    ...(options.onConnectionError ? { onConnectionError: options.onConnectionError } : {}),
  });
  const client = createGitHubAppClient({
    appId: options.appId,
    privateKey: options.privateKey,
    baseUrl: options.apiUrl,
    ...(options.fetch ? { fetch: options.fetch } : {}),
  });
  const github = createGitHubAdapter(client);
  const mirrors = createMirrors({
    workdir: options.workdir ?? join(tmpdir(), 'ahal'),
    remoteUrl: options.remoteUrl ?? gitRemoteFor(options.apiUrl),
    ...(options.remoteUrl
      ? {}
      : { token: (r: MirrorRepo) => github.gitToken(r.installationId, r.fullName) }),
  });
  const backfill = createQueue('backfill-repo', options.connection);
  const trackOutcomes = createQueue('track-outcomes', options.connection);
  const mineHistory = createQueue('mine-history', options.connection);
  const metrics = options.metrics ?? createWorkerMetrics();
  const outcomeMetrics: OutcomeMetrics = metrics;
  const actions = createActionsSource(client);
  const enqueueTrackOutcomes: GithubApp['enqueueTrackOutcomes'] = async ({
    repoId,
    installationId,
    predictionId,
    key,
  }) => {
    await trackOutcomes.add(
      'track-outcomes',
      { repoId, installationId, predictionId },
      { jobId: `outcomes.${predictionId}.${key}` },
    );
  };
  const history: HistoryDeps = {
    db,
    checkout: mirrorCheckout(db, mirrors),
    backfillState: (tenant, repoId, state) =>
      withTenant(db, tenant, (tx) => setBackfillState(tx, repoId, state)),
  };
  const app: AppDeps = {
    analyzePr: { db, redis: options.connection, github, mirrors, metrics, ...options.analyze },
    ingestCi: { db, actions },
    trackOutcomes: {
      db,
      actions,
      metrics: outcomeMetrics,
      ...(options.outcomesNow ? { now: options.outcomesNow } : {}),
      async enqueueMineHistory({ repoId, installationId, untilSha }) {
        // The same job ID as a push's (S01): a push already queued for this head is not mined twice.
        await mineHistory.add(
          'mine-history',
          { repoId, installationId, untilSha },
          { jobId: `mine.${repoId}.${untilSha}` },
        );
      },
    },
    githubSync: {
      db,
      github,
      mirrors,
      enqueueTrackOutcomes,
      async enqueueBackfill({ repoId, installationId, deliveryId }) {
        await backfill.add(
          'backfill-repo',
          { repoId, installationId },
          { jobId: `backfill.${repoId}.${deliveryId}` },
        );
      },
    },
  };
  return {
    app,
    history,
    db,
    github,
    client,
    mirrors,
    enqueueTrackOutcomes,
    outcomeMetrics,
    metrics,
    async close() {
      await backfill.close();
      await trackOutcomes.close();
      await mineHistory.close();
      await db.close();
    },
  };
}
