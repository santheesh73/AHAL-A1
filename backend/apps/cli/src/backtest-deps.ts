// Real dependencies of `ahal backtest`, loaded on first use (the indexer's wasm runtime, Postgres only with --store).
import { rmdirSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';

import type { BacktestDeps, MutationRunner } from './backtest.js';
import { fullNameOf } from './backtest.js';

export function loadBacktestDeps(): Promise<BacktestDeps> {
  return Promise.resolve({
    analyzeRepo: async (o) => (await import('@ahal/indexer')).analyzeRepo(o),
    readFile: (path) => readFile(path, 'utf8'),
    readOptional: async (path) => {
      try {
        return await readFile(path, 'utf8');
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw e;
      }
    },
    writeFile: (path, data) => writeFile(path, data),
    mkdir: async (path) => {
      await mkdir(path, { recursive: true });
    },
    // T1: installs and runs the benchmark repository's test suite in a throwaway worktree (ADR 0015).
    mutation: async (): Promise<MutationRunner> => {
      const bench = await import('@ahal/bench');
      const workRoot = await mkdtemp(join(process.env.AHAL_T1_WORKDIR ?? tmpdir(), 'ahal-t1-'));
      // Each PR's worktree is removed after its run; the empty work root goes when the CLI exits.
      process.once('exit', () => {
        try {
          rmdirSync(workRoot);
        } catch {
          // not empty (a worktree could not be removed) or already gone
        }
      });
      return ({ clone, pr, result }) =>
        bench.runT1(
          {
            clone,
            sha: pr.sha,
            changed: result.impact.changed,
            head: result.headSnapshot,
            workRoot,
          },
          bench.nodeExec,
          bench.nodeFs,
          () => performance.now(),
        );
    },
    store: async ({ repo, backtest, run }) => {
      const url = process.env.DATABASE_URL;
      const installation = process.env.AHAL_BENCH_INSTALLATION;
      if (!url || !installation)
        throw new Error(
          '--store needs DATABASE_URL and AHAL_BENCH_INSTALLATION (the tenant to write to)',
        );
      const db = await import('@ahal/db');
      const client = db.createDb(url, { max: 1 });
      try {
        await db.migrate(client);
        await db.createTenantSchema(client, installation);
        const repoId = `bench_${repo.name}`;
        await db.withTenant(client, installation, async (tx) => {
          await db.upsertRepo(tx, {
            id: repoId,
            fullName: fullNameOf(repo.url),
            defaultBranch: 'main',
          });
          await db.saveBacktestRun(tx, {
            repoId,
            backtest,
            official: run.meta.official,
            baselines: {
              beyondDiff: run.summary.beyondDiff,
              t2: run.summary.t2,
              t3: run.summary.t3,
              t1Structural: run.summary.t1Structural,
              stopRule: run.summary.stopRule,
            },
          });
        });
        return `${backtest.runId} (tenant ${installation}, repo ${repoId})`;
      } finally {
        await client.close();
      }
    },
    now: () => new Date(),
    clock: () => performance.now(),
  });
}
