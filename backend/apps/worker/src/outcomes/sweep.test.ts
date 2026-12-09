import { pino } from 'pino';
import { describe, expect, it, vi } from 'vitest';

import type { DbClient } from '@ahal/db';
import type { Redis } from '@ahal/queues';

const failing = new Set<string>();
vi.mock('@ahal/db', () => ({
  liveInstallations: () =>
    Promise.resolve([
      { id: 'inst_A', githubInstallationId: 1 },
      { id: 'inst_B', githubInstallationId: 2 },
    ]),
  withTenant: (_db: unknown, tenant: string, fn: (tx: unknown) => Promise<unknown>) =>
    failing.has(tenant) ? Promise.reject(new Error(`${tenant} is broken`)) : fn({}),
  windowsToTrack: () =>
    Promise.resolve({ open: [{ predictionId: 'pred_1', repoId: 'repo_1' }], unopened: [] }),
  windowCandidate: () => Promise.resolve({ skip: 'no_prediction' }),
  outcomeCompleteness: () =>
    Promise.resolve({
      due: 1,
      closed: 0,
      overdue: [],
      mergedWithoutWindow: [],
      mergedWithoutMergeSha: 2,
    }),
}));

const { outcomeSweepOnce } = await import('./sweep.js');

/** A Redis fake with SET NX PX semantics (enough for the lock). */
function fakeRedis() {
  const keys = new Map<string, number>();
  let now = 0;
  return {
    advance: (ms: number) => (now += ms),
    redis: {
      set: (key: string, _v: string, _px: string, ms: number, _nx: string) => {
        const until = keys.get(key);
        if (until !== undefined && until > now) return Promise.resolve(null);
        keys.set(key, now + ms);
        return Promise.resolve('OK');
      },
    } as unknown as Redis,
  };
}

describe('outcomeSweepOnce', () => {
  it('sweeps every installation even when one fails, and alerts on the failure', async () => {
    failing.add('inst_A');
    const lines: { alert?: string; tenant?: string }[] = [];
    const logger = pino(
      { level: 'info' },
      { write: (l: string) => void lines.push(JSON.parse(l) as (typeof lines)[number]) },
    );
    const enqueue = vi.fn(() => Promise.resolve());
    const { redis } = fakeRedis();
    const result = await outcomeSweepOnce({
      db: {} as DbClient,
      redis,
      logger,
      enqueue,
      now: () => Date.parse('2026-12-09T10:30:00Z'),
    });
    expect(result).toMatchObject({
      enqueued: 1,
      due: 1,
      failedTenants: ['inst_A'],
      mergedWithoutMergeSha: 2,
    });
    expect(enqueue).toHaveBeenCalledWith({
      predictionId: 'pred_1',
      repoId: 'repo_1',
      installationId: 2,
      key: 'sweep-2026-12-09T10',
    });
    expect(lines.filter((l) => l.alert === 'outcome_sweep_failed').map((l) => l.tenant)).toEqual([
      'inst_A',
    ]);
    failing.clear();
  });

  it('runs once per interval across workers: the lock outlives the hourly tick', async () => {
    const { redis, advance } = fakeRedis();
    const o = {
      db: {} as DbClient,
      redis,
      logger: pino({ level: 'silent' }),
      enqueue: () => Promise.resolve(),
    };
    expect(await outcomeSweepOnce(o)).not.toBeNull();
    advance(3_600_000);
    expect(await outcomeSweepOnce(o)).toBeNull();
    advance(23 * 3_600_000);
    expect(await outcomeSweepOnce(o)).not.toBeNull();
  });
});
