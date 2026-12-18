// Integration: `ahal data delete` and `ahal reprocess` against Postgres 16 and Redis 7 (Testcontainers).
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { RedisContainer, type StartedRedisContainer } from '@testcontainers/redis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  addRepos,
  createDb,
  findInstallation,
  migrate,
  registerInstallation,
  tenantSchemaName,
  upsertPullRequest,
  withTenant,
  type DbClient,
} from '@ahal/db';
import {
  addDeadLetter,
  createDeadLetterQueue,
  createQueue,
  createRedisConnection,
} from '@ahal/queues';

import { loadOpsDeps } from '../src/ops.js';

const HEAD = 'b'.repeat(40);
const BASE = 'c'.repeat(40);

describe('ahal data delete / reprocess', () => {
  let pgc: StartedPostgreSqlContainer;
  let redisc: StartedRedisContainer;
  let client: DbClient;
  const env: Record<string, string | undefined> = {};

  beforeAll(async () => {
    [pgc, redisc] = await Promise.all([
      new PostgreSqlContainer('postgres:16-alpine').start(),
      new RedisContainer('redis:7-alpine').start(),
    ]);
    client = createDb(pgc.getConnectionUri(), { max: 2 });
    await migrate(client);
    for (const k of ['DATABASE_URL', 'REDIS_URL']) env[k] = process.env[k];
    process.env.DATABASE_URL = pgc.getConnectionUri();
    process.env.REDIS_URL = redisc.getConnectionUrl();
  }, 120_000);
  afterAll(async () => {
    for (const [k, v] of Object.entries(env))
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    await client?.close();
    await Promise.all([pgc?.stop(), redisc?.stop()]);
  });

  async function install(id: string, githubInstallationId: number) {
    await registerInstallation(client, { id, githubInstallationId, accountLogin: 'acme' });
    await withTenant(client, id, async (tx) => {
      await addRepos(tx, [
        {
          id: 'repo_01JD8Y6Q3W',
          githubRepoId: 44,
          fullName: 'acme/shop',
          defaultBranch: 'main',
          private: true,
        },
      ]);
      await upsertPullRequest(tx, {
        id: 'pr_44_7',
        repoId: 'repo_01JD8Y6Q3W',
        number: 7,
        headSha: HEAD,
        updatedAt: '2026-12-01T00:00:00Z',
        meta: {
          title: 't',
          url: 'https://x/7',
          authorLogin: 'a',
          baseRef: 'main',
        },
      });
    });
  }

  it('reprocess enqueues analyze-pr for the stored head with a fresh job ID', async () => {
    await install('inst_000000000R', 701);
    const ops = await loadOpsDeps();
    const connection = createRedisConnection(process.env.REDIS_URL!);
    const queue = createQueue('analyze-pr', connection);
    try {
      const r = await ops.reprocess({
        installation: '701',
        repo: 'acme/shop',
        pr: 7,
        baseSha: BASE,
      });
      expect(r).toMatchObject({ headSha: HEAD, baseRef: 'main' });
      expect(r.jobId).toMatch(new RegExp(`^repo_01JD8Y6Q3W\\.7\\.${HEAD}\\.reprocess\\d+$`));
      const job = await queue.getJob(r.jobId);
      expect(job?.data).toMatchObject({
        repoId: 'repo_01JD8Y6Q3W',
        installationId: 701,
        prNumber: 7,
        headSha: HEAD,
        baseSha: BASE,
        repo: { githubRepoId: 44, fullName: 'acme/shop', private: true },
      });
      await expect(
        ops.reprocess({ installation: '701', repo: 'acme/shop', pr: 8, baseSha: BASE }),
      ).rejects.toThrow('no stored pull request acme/shop#8');
      await expect(
        ops.reprocess({ installation: '701', repo: 'acme/none', pr: 7, baseSha: BASE }),
      ).rejects.toThrow('no repository acme/none');
    } finally {
      await queue.close();
      await connection.quit();
      await ops.close();
    }
  });

  it('data delete refuses an installed tenant without the flag, then purges and tombstones', async () => {
    await install('inst_000000000S', 702);
    const ops = await loadOpsDeps();
    const connection = createRedisConnection(process.env.REDIS_URL!);
    const dlq = createDeadLetterQueue(connection);
    const letter = (installationId: number, jobId: string) =>
      addDeadLetter(dlq, {
        queue: 'analyze-pr',
        jobId,
        data: { installationId, repoId: 'repo_01JD8Y6Q3W', prMeta: { title: 'secret' } },
        reason: 'exhausted',
        error: 'x',
        attemptsMade: 5,
        failedAt: '2026-12-10T00:00:00Z',
      });
    try {
      await letter(702, 'mine');
      await letter(703, 'theirs');
      await expect(
        ops.deleteInstallationData('inst_000000000S', { evenIfInstalled: false }),
      ).rejects.toThrow(/still installed/);
      expect((await findInstallation(client, '702'))?.deletedAt).toBeNull();

      const t = await ops.deleteInstallationData('702', { evenIfInstalled: true });
      expect(t).toMatchObject({ installationId: 'inst_000000000S', githubInstallationId: 702 });
      expect(t !== 'already_purged' && t.counts).toMatchObject({ repos: 1, pull_requests: 1 });
      const schema = await client.pool.query('SELECT 1 FROM pg_namespace WHERE nspname = $1', [
        tenantSchemaName('inst_000000000S'),
      ]);
      expect(schema.rowCount).toBe(0);
      // Its dead letters went with it; another installation's stay, without PR display fields.
      const left = await dlq.getJobs(['waiting', 'delayed', 'failed']);
      expect(left.map((j) => (j.data as { jobId: string }).jobId)).toEqual(['theirs']);
      expect((left[0]!.data as { data: Record<string, unknown> }).data.prMeta).toBeUndefined();
      expect(await ops.deleteInstallationData('702', { evenIfInstalled: true })).toBe(
        'already_purged',
      );
      await expect(ops.deleteInstallationData('999', { evenIfInstalled: true })).rejects.toThrow(
        'no installation 999',
      );
      // A purged installation cannot be reprocessed.
      await expect(
        ops.reprocess({ installation: '702', repo: 'acme/shop', pr: 7, baseSha: BASE }),
      ).rejects.toThrow('no installed installation 702');
    } finally {
      await dlq.close();
      await connection.quit();
      await ops.close();
    }
  });
});
