// End-to-end backfill timing (NFR-02): mine a local full clone and store it in a throwaway Postgres (Testcontainers),
// i.e. exactly what the backfill-repo job does. Prints mine / store / total and the per-50k-commit extrapolation.
//   pnpm --filter @ahal/history bench:backfill --repo <full clone> [--head <rev>] [--out timings.json]
import { writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';

import { PostgreSqlContainer } from '@testcontainers/postgresql';

import { createDb, createTenantSchema, migrate, upsertRepo, withTenant } from '@ahal/db';

import { runMineJob } from '../src/index.js';

const { values } = parseArgs({
  options: {
    repo: { type: 'string' },
    head: { type: 'string', default: 'HEAD' },
    out: { type: 'string' },
    concurrency: { type: 'string', default: '8' },
  },
});
if (!values.repo) throw new Error('--repo is required');

const container = await new PostgreSqlContainer('postgres:16-alpine').start();
const db = createDb(container.getConnectionUri(), { max: 4 });
try {
  await migrate(db);
  const inst = 'inst_01JD8Y3A1BENCH';
  await createTenantSchema(db, inst);
  await withTenant(db, inst, (tx) =>
    upsertRepo(tx, { id: 'repo_bench', fullName: 'bench/bench', defaultBranch: 'main' }),
  );
  const started = performance.now();
  const job = await runMineJob({
    db,
    installationId: inst,
    repoId: 'repo_bench',
    repoPath: values.repo,
    head: values.head,
    mode: 'full',
    concurrency: Number(values.concurrency),
  });
  const totalMs = performance.now() - started;
  const mineMs = job.result.timings.totalMs;
  const commits = job.result.commits.length;
  const report = {
    commits,
    pairs: job.pairs,
    stats: job.result.stats,
    timings: {
      ...Object.fromEntries(
        Object.entries(job.result.timings).map(([k, v]: [string, number]) => [k, Math.round(v)]),
      ),
      storeMs: Math.round(totalMs - mineMs),
      jobMs: Math.round(totalMs),
    },
    per50kMinutes: Number((((totalMs / commits) * 50_000) / 60_000).toFixed(1)),
  };
  const text = JSON.stringify(report, null, 2);
  console.log(text);
  if (values.out) await writeFile(values.out, `${text}\n`);
} finally {
  await db.pool.end();
  await container.stop();
}
