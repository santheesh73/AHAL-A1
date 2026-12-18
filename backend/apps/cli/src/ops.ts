// Operator commands (B9; runbooks in docs/runbooks/): dead letters (REDIS_URL), data deletion and reprocessing a
// PR (DATABASE_URL + REDIS_URL).
import type { Command } from 'commander';

import type { DbClient, Tombstone } from '@ahal/db';

export interface DeadLetterRow {
  id: string;
  queue: string;
  jobId: string;
  reason: string;
  attemptsMade: number;
  failedAt: string;
  error: string;
}

export interface OpsDeps {
  listDeadLetters(limit: number): Promise<DeadLetterRow[]>;
  /** Re-enqueues the dead letter's job on its own queue under a new job ID, then removes it; returns that ID. */
  retryDeadLetter(id: string): Promise<string>;
  /** Removes one dead letter; false if it does not exist. */
  dropDeadLetter(id: string): Promise<boolean>;
  /**
   * Deletes an installation's data now (ADR 0019): refuses one still installed unless `evenIfInstalled`, which also
   * marks it deleted. Returns the tombstone, or `already_purged`.
   */
  deleteInstallationData(
    ref: string,
    opts: { evenIfInstalled: boolean },
  ): Promise<Tombstone | 'already_purged'>;
  /** Enqueues analyze-pr for a stored open PR under a fresh job ID. */
  reprocess(input: ReprocessInput): Promise<ReprocessResult>;
  close(): Promise<void>;
}

export interface ReprocessInput {
  /** `inst_…` or the GitHub installation ID. */
  installation: string;
  /** owner/name */
  repo: string;
  pr: number;
  /** The base branch's current tip (the diff base is its merge base with the head). */
  baseSha: string;
  /** Defaults to the stored head. */
  headSha?: string;
}

export interface ReprocessResult {
  jobId: string;
  headSha: string;
  baseRef: string | null;
}

interface Io {
  out: (line: string) => void;
  err: (line: string) => void;
  exit: (code: number) => never;
}

/** Real deps: BullMQ on REDIS_URL. */
export async function loadOpsDeps(): Promise<OpsDeps> {
  const q = await import('@ahal/queues');
  type Connection = ReturnType<typeof q.createRedisConnection>;
  let redis: {
    connection: Connection;
    deadLetters: ReturnType<typeof q.createDeadLetterQueue>;
  } | null = null;
  const useRedis = () => {
    if (redis) return redis;
    const url = process.env.REDIS_URL;
    if (!url) throw new Error('this command needs REDIS_URL');
    const connection = q.createRedisConnection(url);
    redis = { connection, deadLetters: q.createDeadLetterQueue(connection) };
    return redis;
  };
  let db: DbClient | null = null;
  const useDb = async () => {
    if (db) return db;
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error('this command needs DATABASE_URL');
    const { createDb } = await import('@ahal/db');
    const client = createDb(url, { max: 1 });
    db = client;
    return client;
  };
  const read = async (id: string) => {
    const job = await useRedis().deadLetters.getJob(id);
    return job ? { job, entry: q.DeadLetterSchema.parse(job.data) } : null;
  };
  return {
    async listDeadLetters(limit) {
      const jobs = await useRedis().deadLetters.getJobs(['waiting', 'delayed'], 0, limit - 1, true);
      return jobs.flatMap((job) => {
        const parsed = q.DeadLetterSchema.safeParse(job.data);
        if (!parsed.success || !job.id) return [];
        const { queue, jobId, reason, attemptsMade, failedAt, error } = parsed.data;
        return [{ id: job.id, queue, jobId, reason, attemptsMade, failedAt, error }];
      });
    },
    async retryDeadLetter(id) {
      const found = await read(id);
      if (!found) throw new Error(`no dead letter ${id}`);
      const { entry, job } = found;
      const schema = q.JOB_PAYLOADS[entry.queue];
      // analyze-pr measures latency from receipt: a retry is a new receipt.
      const raw =
        entry.queue === 'analyze-pr' && typeof entry.data === 'object' && entry.data !== null
          ? { ...(entry.data as Record<string, unknown>), receivedAt: Date.now() }
          : entry.data;
      const data = schema.parse(raw);
      const queue = q.createQueue(entry.queue, useRedis().connection);
      try {
        const newId = `${entry.jobId}.retry${Date.now()}`;
        await queue.add(entry.queue, data, { jobId: newId });
        await job.remove();
        return newId;
      } finally {
        await queue.close();
      }
    },
    async dropDeadLetter(id) {
      const found = await read(id);
      if (!found) return false;
      await found.job.remove();
      return true;
    },
    async deleteInstallationData(ref, opts) {
      const dbm = await import('@ahal/db');
      const client = await useDb();
      const { deadLetters } = useRedis(); // needed after the purge: fail before deleting anything
      const inst = await dbm.findInstallation(client, ref);
      if (!inst) throw new Error(`no installation ${ref}`);
      if (inst.purgedAt) return 'already_purged';
      if (!inst.deletedAt && !opts.evenIfInstalled)
        throw new Error(
          `installation ${inst.id} is still installed: ask the customer to uninstall the App, or pass --even-if-installed`,
        );
      const now = new Date();
      await dbm.requestDeletion(client, inst.id, now);
      const tombstone = await dbm.purgeInstallation(client, inst.id, now);
      if (!tombstone)
        throw new Error(`installation ${inst.id} was reinstalled meanwhile; nothing deleted`);
      // Outside Postgres: its dead letters now; each worker prunes its repository mirrors within the hour.
      await q.dropDeadLettersFor(deadLetters, tombstone.githubInstallationId);
      return tombstone;
    },
    async reprocess(input) {
      const dbm = await import('@ahal/db');
      const client = await useDb();
      const inst = await dbm.findInstallation(client, input.installation);
      if (!inst || inst.deletedAt)
        throw new Error(`no installed installation ${input.installation}`);
      const found = await dbm.withTenant(client, inst.id, async (tx) => {
        const { rows } = await tx.query<{
          repo_id: string;
          github_repo_id: string | null;
          private: boolean | null;
          disabled_at: Date | null;
          head_sha: string | null;
          state: string | null;
          base_ref: string | null;
        }>(
          `SELECT r.id AS repo_id, r.github_repo_id, r.private, r.disabled_at, p.head_sha, p.state, p.base_ref
           FROM repos r LEFT JOIN pull_requests p ON p.repo_id = r.id AND p.number = $2
           WHERE r.full_name = $1`,
          [input.repo, input.pr],
        );
        return rows[0];
      });
      if (!found?.github_repo_id) throw new Error(`no repository ${input.repo} in ${inst.id}`);
      if (found.disabled_at) throw new Error(`${input.repo} was removed from the App`);
      if (!found.head_sha) throw new Error(`no stored pull request ${input.repo}#${input.pr}`);
      if (found.state !== 'open') throw new Error(`${input.repo}#${input.pr} is ${found.state}`);
      const headSha = input.headSha ?? found.head_sha;
      const data = q.JOB_PAYLOADS['analyze-pr'].parse({
        repoId: found.repo_id,
        installationId: inst.githubInstallationId,
        prNumber: input.pr,
        headSha,
        baseSha: input.baseSha,
        repo: {
          githubRepoId: Number(found.github_repo_id),
          fullName: input.repo,
          ...(found.private === null ? {} : { private: found.private }),
        },
        receivedAt: Date.now(),
      });
      const jobId = `${q.analyzePrJobId(found.repo_id, input.pr, headSha)}.reprocess${Date.now()}`;
      const queue = q.createQueue('analyze-pr', useRedis().connection);
      try {
        await queue.add('analyze-pr', data, { jobId });
      } finally {
        await queue.close();
      }
      return { jobId, headSha, baseRef: found.base_ref };
    },
    async close() {
      if (redis) {
        await redis.deadLetters.close();
        await redis.connection.quit();
      }
      await db?.close();
    },
  };
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function addOpsCommands(
  program: Command,
  io: Io,
  deps: () => Promise<OpsDeps>,
  failureExitCode: number,
): void {
  const withDeps = async (fn: (d: OpsDeps) => Promise<void>) => {
    let d: OpsDeps | undefined;
    try {
      d = await deps();
      await fn(d);
    } catch (e) {
      io.err(`error: ${message(e)}`);
      return io.exit(failureExitCode);
    } finally {
      await d?.close().catch(() => undefined);
    }
  };

  const dlq = program.command('dlq').description('dead-lettered jobs (B9; REDIS_URL)');
  dlq
    .command('list')
    .description('list dead letters, oldest first')
    .option('--limit <n>', 'at most this many', '100')
    .action((flags: { limit: string }) =>
      withDeps(async (d) => {
        const limit = Number(flags.limit);
        if (!Number.isInteger(limit) || limit < 1)
          throw new Error('--limit must be a positive integer');
        const rows = await d.listDeadLetters(limit);
        for (const r of rows)
          io.out(
            [
              r.id,
              r.queue,
              r.jobId,
              r.reason,
              `attempts=${r.attemptsMade}`,
              r.failedAt,
              r.error,
            ].join('\t'),
          );
        io.err(`${rows.length} dead letter(s)`);
      }),
    );
  dlq
    .command('retry <id>')
    .description('re-enqueue a dead letter on its queue (new job ID), then remove it')
    .action((id: string) =>
      withDeps(async (d) => {
        io.out(`re-enqueued as ${await d.retryDeadLetter(id)}`);
      }),
    );
  dlq
    .command('drop <id>')
    .description('remove a dead letter without re-running it')
    .action((id: string) =>
      withDeps(async (d) => {
        if (!(await d.dropDeadLetter(id))) throw new Error(`no dead letter ${id}`);
        io.out(`dropped ${id}`);
      }),
    );

  program
    .command('data')
    .description('customer data (B9, ADR 0019; DATABASE_URL + REDIS_URL)')
    .command('delete')
    .description(
      "delete an installation's data now: drops its tenant schema and public rows, keeps a tombstone (irreversible)",
    )
    .requiredOption('--installation <id>', 'inst_… or the GitHub installation ID')
    .option('--confirm', 'required: this cannot be undone')
    .option(
      '--even-if-installed',
      'also delete an installation that is still installed (stops serving it)',
    )
    .action((flags: { installation: string; confirm?: boolean; evenIfInstalled?: boolean }) =>
      withDeps(async (d) => {
        if (!flags.confirm)
          throw new Error('refusing without --confirm: deletion cannot be undone');
        const result = await d.deleteInstallationData(flags.installation, {
          evenIfInstalled: flags.evenIfInstalled === true,
        });
        if (result === 'already_purged') {
          io.out(`installation ${flags.installation} was already deleted`);
          return;
        }
        // The confirmation line restores re-apply deletions from (runbooks restore-backup, data-deletion).
        io.err(
          JSON.stringify({
            event: 'deletion_confirmation',
            installationId: result.installationId,
            githubInstallationId: result.githubInstallationId,
            purgedAt: result.purgedAt,
            counts: result.counts,
          }),
        );
        io.out(JSON.stringify(result, null, 2));
      }),
    );

  program
    .command('reprocess')
    .description('analyse a stored open PR again (B9; DATABASE_URL + REDIS_URL)')
    .requiredOption('--installation <id>', 'inst_… or the GitHub installation ID')
    .requiredOption('--repo <owner/name>', 'the repository')
    .requiredOption('--pr <n>', 'the pull request number')
    .requiredOption(
      '--base <sha>',
      "the base branch's current tip (git ls-remote <repo url> refs/heads/<base branch>)",
    )
    .option('--head <sha>', 'the head to analyse (default: the stored head)')
    .action(
      (flags: { installation: string; repo: string; pr: string; base: string; head?: string }) =>
        withDeps(async (d) => {
          const pr = Number(flags.pr);
          if (!Number.isInteger(pr) || pr < 1) throw new Error('--pr must be a positive integer');
          for (const [name, v] of [
            ['--base', flags.base],
            ['--head', flags.head],
          ] as const)
            if (v !== undefined && !/^[0-9a-f]{40}$/.test(v))
              throw new Error(`${name} must be a full 40-character commit SHA`);
          const r = await d.reprocess({
            installation: flags.installation,
            repo: flags.repo,
            pr,
            baseSha: flags.base,
            ...(flags.head ? { headSha: flags.head } : {}),
          });
          io.out(
            `enqueued ${r.jobId} (head ${r.headSha}${r.baseRef ? `, base branch ${r.baseRef}` : ''})`,
          );
        }),
    );
}
