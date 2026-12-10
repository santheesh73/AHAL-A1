// Operator commands (B9; runbooks in docs/runbooks/): dead letters. Reads REDIS_URL (and DATABASE_URL where noted).
import type { Command } from 'commander';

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
  close(): Promise<void>;
}

interface Io {
  out: (line: string) => void;
  err: (line: string) => void;
  exit: (code: number) => never;
}

/** Real deps: BullMQ on REDIS_URL. */
export async function loadOpsDeps(): Promise<OpsDeps> {
  const url = process.env.REDIS_URL;
  if (!url) throw new Error('this command needs REDIS_URL');
  const q = await import('@ahal/queues');
  const connection = q.createRedisConnection(url);
  const deadLetters = q.createDeadLetterQueue(connection);
  const read = async (id: string) => {
    const job = await deadLetters.getJob(id);
    return job ? { job, entry: q.DeadLetterSchema.parse(job.data) } : null;
  };
  return {
    async listDeadLetters(limit) {
      const jobs = await deadLetters.getJobs(['waiting', 'delayed'], 0, limit - 1, true);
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
      const queue = q.createQueue(entry.queue, connection);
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
    async close() {
      await deadLetters.close();
      await connection.quit();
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
}
