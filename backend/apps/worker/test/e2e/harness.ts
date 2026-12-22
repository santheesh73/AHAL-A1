// Local end-to-end harness (B6 acceptance, ADR 0016): the real API (S01 over HTTP) and the real workers, real Postgres 16
// and Redis 7 (Testcontainers), real git, and a fake GitHub REST API. Webhooks are signed like GitHub's and sent over
// HTTP; clones come from a local bare repository instead of github.com. Used by e2e.int.test.ts (a small generated
// repository) and by `pnpm --filter @ahal/worker e2e` (20 pushes on a real repository, latency measured).
import { execFileSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { sign } from '@octokit/webhooks-methods';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { RedisContainer, type StartedRedisContainer } from '@testcontainers/redis';
import { pino, type Logger } from 'pino';

import { buildApp, createOidcVerifier, createRedisWebhookSink } from '@ahal/api';
import { loadApiConfig } from '@ahal/config';
import { installationIdOf, repoIdOf } from '@ahal/contracts';
import { createDb, migrate, withTenant, type DbClient } from '@ahal/db';
import { loadHistoryState } from '@ahal/history';
import { createQueue, createRedisConnection, type QueueName, type Redis } from '@ahal/queues';

import { createGithubApp, type GithubApp } from '../../src/github-app.js';
import { startWorkers, type WorkerPool } from '../../src/workers.js';
import { startFakeGitHub, type FakeGitHub } from './fake-github.js';

export const APP_ID = '424242';
export const INSTALLATION_ID = 77;
const WEBHOOK_SECRET = 'e2e-webhook-secret';

export interface HarnessRepo {
  /** Bare repository that plays github.com (`refs/heads/<default>`, `refs/pull/<n>/head`). */
  upstream: string;
  fullName: string;
  githubRepoId: number;
  defaultBranch: string;
}

export interface Harness {
  gh: FakeGitHub;
  db: DbClient;
  redis: Redis;
  tenant: string;
  repoId: string;
  apiUrl: string;
  /** The workers' GitHub App pipeline (B8: its track-outcomes enqueue and outcome metrics). */
  githubApp: GithubApp;
  /** Signs and POSTs a webhook to the API; returns the HTTP status. */
  deliver(event: string, payload: object): Promise<number>;
  /** Waits until a queue has no waiting, delayed or active job. */
  drain(queue: QueueName, timeoutMs: number): Promise<void>;
  installAndBackfill(timeoutMs: number): Promise<void>;
  setSettings(settings: Record<string, unknown>): Promise<void>;
  close(): Promise<void>;
}

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
export { git };

let deliverySeq = 0;

export async function startHarness(options: {
  repo: HarnessRepo;
  scip: boolean;
  concurrency?: number;
  logLevel?: string;
  /** Base indexes kept in the worker process (0: every analysis loads the stored base snapshot, as after a restart). */
  baseCacheSize?: number;
  /** The outcome tracker's clock (B8: tests move it past a window's 14 days). */
  outcomesNow?: () => number;
  /** B11: serve S05/S06, trusting Actions OIDC tokens from this issuer (a local fake). */
  actionsOidcIssuer?: string;
}): Promise<Harness> {
  const { repo } = options;
  const { privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });
  const workdir = mkdtempSync(join(tmpdir(), 'ahal-e2e-'));
  const logger: Logger = pino({ level: options.logLevel ?? 'silent' });

  let pg: StartedPostgreSqlContainer | undefined;
  let redisContainer: StartedRedisContainer | undefined;
  let api: Awaited<ReturnType<typeof buildApp>> | undefined;
  let pool: WorkerPool | undefined;
  let githubApp: GithubApp | undefined;
  let gh: FakeGitHub | undefined;
  const connections: Redis[] = [];
  const cleanup = async () => {
    await api?.close().catch(() => undefined);
    await pool?.close().catch(() => undefined);
    await githubApp?.close().catch(() => undefined);
    for (const c of connections) c.disconnect();
    await gh?.close().catch(() => undefined);
    await Promise.allSettled([pg?.stop(), redisContainer?.stop()]);
    rmSync(workdir, { recursive: true, force: true });
  };

  try {
    gh = await startFakeGitHub({ appId: APP_ID, privateKey });
    [pg, redisContainer] = await Promise.all([
      new PostgreSqlContainer('postgres:16-alpine').start(),
      new RedisContainer('redis:7-alpine').start(),
    ]);
    const databaseUrl = pg.getConnectionUri();
    const redisUrl = redisContainer.getConnectionUrl();
    const db = createDb(databaseUrl);
    await migrate(db);

    // API: the S01 route with its Redis sink, on a real port.
    const apiRedis = createRedisConnection(redisUrl, {
      maxRetriesPerRequest: 1,
      enableOfflineQueue: false,
    });
    connections.push(apiRedis);
    if (apiRedis.status !== 'ready')
      await new Promise((resolve) => apiRedis.once('ready', resolve));
    const sink = createRedisWebhookSink(apiRedis);
    api = await buildApp({
      config: loadApiConfig({
        NODE_ENV: 'test',
        LOG_LEVEL: 'silent',
        DATABASE_URL: databaseUrl,
        REDIS_URL: redisUrl,
        WEB_ORIGIN: 'http://localhost:5173',
        SESSION_SECRET: 'x'.repeat(40),
        GITHUB_WEBHOOK_SECRET: WEBHOOK_SECRET,
        GITHUB_APP_ID: APP_ID,
        METRICS_TOKEN: 'metrics-token-0123456789',
      }),
      logger,
      checks: { postgres: () => db.ping(), redis: async () => void (await apiRedis.ping()) },
      webhooks: { sink },
      ...(options.actionsOidcIssuer
        ? {
            actions: {
              db,
              verifier: createOidcVerifier({ issuer: options.actionsOidcIssuer, audience: 'ahal' }),
            },
          }
        : {}),
    });
    api.addHook('onClose', () => sink.close());
    const apiUrl = await api.listen({ port: 0, host: '127.0.0.1' });

    // Workers: the GitHub App pipeline against the fake GitHub, cloning from the local upstream.
    const connection = createRedisConnection(redisUrl);
    githubApp = createGithubApp({
      databaseUrl,
      appId: APP_ID,
      privateKey,
      apiUrl: gh.url,
      connection,
      workdir,
      remoteUrl: () => repo.upstream,
      ...(options.outcomesNow ? { outcomesNow: options.outcomesNow } : {}),
      analyze: {
        scip: options.scip,
        ...(options.baseCacheSize === undefined ? {} : { baseCacheSize: options.baseCacheSize }),
      },
    });
    pool = await startWorkers({
      connection,
      concurrency: options.concurrency ?? 2,
      logger,
      app: githubApp.app,
      history: githubApp.history,
      metrics: githubApp.metrics,
    });

    const probe = createRedisConnection(redisUrl);
    connections.push(probe);
    const tenant = installationIdOf(INSTALLATION_ID);
    const repoId = repoIdOf(repo.githubRepoId);
    const fake = gh;
    const app = githubApp;

    const harness: Harness = {
      gh: fake,
      db,
      redis: probe,
      tenant,
      repoId,
      apiUrl,
      githubApp: app,
      async deliver(event, payload) {
        const body = JSON.stringify(payload);
        const res = await fetch(`${apiUrl}/webhooks/github`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-github-event': event,
            'x-github-delivery': `e2e-${process.pid}-${++deliverySeq}`,
            'x-hub-signature-256': await sign(WEBHOOK_SECRET, body),
          },
          body,
        });
        return res.status;
      },
      async drain(queue, timeoutMs) {
        const q = createQueue(queue, probe);
        try {
          const deadline = Date.now() + timeoutMs;
          for (;;) {
            const c = await q.getJobCounts('waiting', 'delayed', 'active', 'prioritized');
            if (Object.values(c).every((n) => n === 0)) return;
            if (Date.now() > deadline)
              throw new Error(`${queue} not drained: ${JSON.stringify(c)}`);
            await new Promise((r) => setTimeout(r, 200));
          }
        } finally {
          await q.close();
        }
      },
      async installAndBackfill(timeoutMs) {
        const status = await harness.deliver('installation', {
          action: 'created',
          installation: { id: INSTALLATION_ID, account: { login: repo.fullName.split('/')[0] } },
          repositories: [{ id: repo.githubRepoId, full_name: repo.fullName }],
          sender: { login: 'e2e-admin' },
        });
        if (status !== 202) throw new Error(`installation webhook answered ${status}`);
        const deadline = Date.now() + timeoutMs;
        for (;;) {
          const ready = await withTenant(db, tenant, (tx) => loadHistoryState(tx, repoId)).catch(
            () => null,
          );
          if (ready) return;
          if (Date.now() > deadline) throw new Error('history backfill did not finish in time');
          await new Promise((r) => setTimeout(r, 500));
        }
      },
      async setSettings(settings) {
        await withTenant(db, tenant, (tx) =>
          tx.query('UPDATE repos SET settings = $2 WHERE id = $1', [repoId, settings]),
        );
      },
      async close() {
        await db.close().catch(() => undefined);
        await cleanup();
      },
    };
    return harness;
  } catch (e) {
    await cleanup();
    throw e;
  }
}

/** A `pull_request` webhook payload as GitHub sends it (the fields AHAL reads, plus realistic context). */
export function pullRequestPayload(
  repo: HarnessRepo,
  input: {
    action: 'opened' | 'synchronize' | 'reopened' | 'closed';
    number: number;
    headSha: string;
    baseSha: string;
    updatedAt: string;
    /** A merged close (B8): the merge commit on the default branch and when it landed. */
    merged?: { sha: string; at: string };
  },
): object {
  const repository = {
    id: repo.githubRepoId,
    full_name: repo.fullName,
    default_branch: repo.defaultBranch,
    private: true,
  };
  return {
    action: input.action,
    number: input.number,
    pull_request: {
      number: input.number,
      title: `Change ${input.number}`,
      html_url: `https://github.test/${repo.fullName}/pull/${input.number}`,
      user: { login: 'e2e-dev' },
      state: input.action === 'closed' ? 'closed' : 'open',
      draft: false,
      updated_at: input.updatedAt,
      merged: input.merged !== undefined,
      merged_at: input.merged?.at ?? null,
      merge_commit_sha: input.merged?.sha ?? null,
      head: { ref: 'feature', sha: input.headSha, repo: repository },
      base: { ref: repo.defaultBranch, sha: input.baseSha, repo: repository },
    },
    repository,
    installation: { id: INSTALLATION_ID },
    sender: { login: 'e2e-dev' },
  };
}

export function checkRunPayload(
  repo: HarnessRepo,
  input: {
    action: 'rerequested' | 'requested_action';
    checkRunId: number;
    headSha: string;
    prNumber: number;
    baseSha: string;
  },
): object {
  const repository = { id: repo.githubRepoId, full_name: repo.fullName };
  return {
    action: input.action,
    ...(input.action === 'requested_action'
      ? { requested_action: { identifier: 'acknowledge' } }
      : {}),
    check_run: {
      id: input.checkRunId,
      name: 'AHAL risk',
      head_sha: input.headSha,
      app: { id: Number(APP_ID) },
      pull_requests: [
        { number: input.prNumber, head: { sha: input.headSha }, base: { sha: input.baseSha } },
      ],
    },
    repository,
    installation: { id: INSTALLATION_ID },
    sender: { login: 'e2e-reviewer' },
  };
}

/** `pull_request.updated_at` for the i-th push (seconds precision, like GitHub). */
export const updatedAt = (i: number) =>
  new Date(Date.UTC(2026, 11, 1, 10, 0, i)).toISOString().replace('.000Z', 'Z');

/** A `push` webhook payload for the default branch (S01 enqueues index-commit and mine-history up to `after`). */
export function pushPayload(repo: HarnessRepo, input: { before: string; after: string }): object {
  return {
    ref: `refs/heads/${repo.defaultBranch}`,
    before: input.before,
    after: input.after,
    created: false,
    deleted: false,
    forced: false,
    commits: [],
    repository: {
      id: repo.githubRepoId,
      full_name: repo.fullName,
      default_branch: repo.defaultBranch,
      private: true,
    },
    installation: { id: INSTALLATION_ID },
    sender: { login: 'e2e-dev' },
    pusher: { name: 'e2e-dev' },
  };
}

/** A `workflow_run.completed` webhook payload (S01 enqueues ingest-ci, one job per run attempt). */
export function workflowRunPayload(
  repo: HarnessRepo,
  run: { id: number; name: string; headSha: string; attempt: number; conclusion: string },
): object {
  return {
    action: 'completed',
    workflow_run: {
      id: run.id,
      name: run.name,
      head_sha: run.headSha,
      status: 'completed',
      conclusion: run.conclusion,
      event: 'push',
      run_attempt: run.attempt,
    },
    repository: {
      id: repo.githubRepoId,
      full_name: repo.fullName,
      default_branch: repo.defaultBranch,
      private: true,
    },
    installation: { id: INSTALLATION_ID },
    sender: { login: 'e2e-dev' },
  };
}
