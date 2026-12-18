import { pino } from 'pino';
import { describe, expect, it, vi } from 'vitest';

import type { DbClient } from '@ahal/db';
import { createWorkerMetrics } from '@ahal/observability';
import type { Redis } from '@ahal/queues';

const failingRetention = new Set<string>();
let failDue = false;
const dropped: number[] = [];
vi.mock('@ahal/queues', () => ({
  dropDeadLettersFor: (_q: unknown, githubInstallationId: number) => {
    dropped.push(githubInstallationId);
    return Promise.resolve(1);
  },
}));
const runs: { kind: string; ok: boolean; counts: Record<string, number> }[] = [];
vi.mock('@ahal/db', () => ({
  dueDeletions: () =>
    failDue
      ? Promise.reject(new Error('db blip'))
      : Promise.resolve([
          { id: 'inst_GONE', githubInstallationId: 9 },
          { id: 'inst_BACK', githubInstallationId: 8 },
        ]),
  retiredRepoIds: () => Promise.resolve(['repo_OLD1', 'repo_OLD2']),
  purgeInstallation: (_db: unknown, id: string) =>
    Promise.resolve(
      id === 'inst_GONE'
        ? {
            installationId: id,
            githubInstallationId: 9,
            deletedAt: '2026-01-01T00:00:00.000Z',
            purgedAt: '2026-02-01T00:00:00.000Z',
            counts: { predictions: 3 },
            repoIds: ['repo_OLD1'],
          }
        : null,
    ),
  liveInstallations: () =>
    Promise.resolve([
      { id: 'inst_A', githubInstallationId: 1 },
      { id: 'inst_B', githubInstallationId: 2 },
    ]),
  applyRetention: (_db: unknown, id: string) =>
    failingRetention.has(id)
      ? Promise.reject(new Error(`${id} is broken`))
      : Promise.resolve({ ci_runs: 2 }),
  lastLifecycleSuccess: (_db: unknown, kind: string) =>
    Promise.resolve(kind === 'retention' ? new Date(1_700_000_000_000) : null),
  recordLifecycleRun: (_db: unknown, run: (typeof runs)[number]) => {
    runs.push(run);
    return Promise.resolve();
  },
}));

const { lifecycleSweepOnce, pruneMirrors, seedLifecycleGauge, LIFECYCLE_SWEEP_LOCK } =
  await import('./sweep.js');

function fakeRedis(): Redis {
  const keys = new Set<string>();
  return {
    set: (key: string) => {
      if (keys.has(key)) return Promise.resolve(null);
      keys.add(key);
      return Promise.resolve('OK');
    },
    del: (key: string) => Promise.resolve(keys.delete(key) ? 1 : 0),
    has: (key: string) => keys.has(key),
  } as unknown as Redis;
}

describe('lifecycleSweepOnce', () => {
  it('purges due installations, applies retention, records runs and alerts on a failure', async () => {
    failingRetention.add('inst_B');
    const lines: { alert?: string; event?: string; tenant?: string; counts?: unknown }[] = [];
    const logger = pino(
      { level: 'info' },
      { write: (l: string) => void lines.push(JSON.parse(l) as (typeof lines)[number]) },
    );
    const metrics = createWorkerMetrics();
    const redis = fakeRedis();
    const opts = { db: {} as DbClient, redis, logger, metrics, now: () => 1_800_000_000_000 };
    const result = await lifecycleSweepOnce(opts);

    expect(result?.purged.map((t) => t.installationId)).toEqual(['inst_GONE']);
    expect(result?.retained).toEqual({ ci_runs: 2 });
    expect(result?.failed).toEqual([{ installationId: 'inst_B', kind: 'retention' }]);
    expect(lines.find((l) => l.event === 'deletion_confirmation')?.counts).toEqual({
      predictions: 3,
    });
    expect(lines.find((l) => l.alert === 'lifecycle_failed')?.tenant).toBe('inst_B');
    expect(runs.map((r) => [r.kind, r.ok])).toEqual([
      ['deletion', true],
      ['retention', false],
    ]);

    const text = await metrics.registry.metrics();
    expect(text).toMatch(/ahal_installations_purged_total\{service="worker"\} 1/);
    expect(text).toMatch(/ahal_retention_rows_deleted_total\{table="ci_runs",service="worker"\} 2/);
    // Only the successful kind moves the staleness gauge.
    expect(text).toMatch(
      /ahal_lifecycle_last_success_timestamp_seconds\{kind="deletion",service="worker"\} 1800000000/,
    );
    expect(text).not.toMatch(/kind="retention"/);

    // Another worker in the same interval does nothing.
    expect(await lifecycleSweepOnce(opts)).toBeNull();
  });

  it('seeds the last-success gauge from lifecycle_runs', async () => {
    const metrics = createWorkerMetrics();
    await seedLifecycleGauge({
      db: {} as DbClient,
      redis: fakeRedis(),
      logger: pino({ level: 'silent' }),
      metrics,
    });
    const text = await metrics.registry.metrics();
    expect(text).toMatch(
      /ahal_lifecycle_last_success_timestamp_seconds\{kind="retention",service="worker"\} 1700000000/,
    );
    expect(text).not.toMatch(/kind="deletion"/);
  });

  it('a purge drops the dead letters; a failing confirmation does not fail the committed purge', async () => {
    dropped.length = 0;
    runs.length = 0;
    failingRetention.clear();
    const lines: { msg?: string }[] = [];
    const logger = pino(
      { level: 'info' },
      { write: (l: string) => void lines.push(JSON.parse(l) as (typeof lines)[number]) },
    );
    const result = await lifecycleSweepOnce({
      db: {} as DbClient,
      redis: fakeRedis(),
      logger,
      deadLetters: {} as never,
      notifier: { purged: () => Promise.reject(new Error('smtp down')) },
    });
    expect(result?.purged.map((t) => t.installationId)).toEqual(['inst_GONE']);
    expect(dropped).toEqual([9]);
    expect(runs.map((r) => [r.kind, r.ok])).toEqual([
      ['deletion', true],
      ['retention', true],
    ]);
    expect(lines.some((l) => l.msg?.startsWith('deletion confirmation not sent'))).toBe(true);
  });

  it('releases the lock when the sweep throws, so the next tick retries', async () => {
    failDue = true;
    const redis = fakeRedis();
    const opts = { db: {} as DbClient, redis, logger: pino({ level: 'silent' }) };
    await expect(lifecycleSweepOnce(opts)).rejects.toThrow('db blip');
    expect((redis as unknown as { has(k: string): boolean }).has(LIFECYCLE_SWEEP_LOCK)).toBe(false);
    failDue = false;
    expect(await lifecycleSweepOnce(opts)).not.toBeNull();
  });
});

describe('pruneMirrors', () => {
  it("removes this worker's mirrors of retired repositories", async () => {
    const removed: string[] = [];
    const n = await pruneMirrors({
      db: {} as DbClient,
      redis: fakeRedis(),
      logger: pino({ level: 'silent' }),
      mirrors: { remove: (id) => (removed.push(id), Promise.resolve()) },
    });
    expect(n).toBe(2);
    expect(removed).toEqual(['repo_OLD1', 'repo_OLD2']);
  });
});
