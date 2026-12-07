import type { Job } from 'bullmq';
import { pino } from 'pino';
import { describe, expect, it, vi } from 'vitest';

import type { DbClient } from '@ahal/db';
import type { MineJobInput, MineJobResult } from '@ahal/history';

import {
  BACKFILL_ERRORS,
  backfillHistoryProcessor,
  mineHistoryProcessor,
  type HistoryDeps,
} from './history.js';

const logger = pino({ level: 'silent' });
const SHA = 'b'.repeat(40);

function deps(overrides: Partial<HistoryDeps> = {}) {
  const release = vi.fn(() => Promise.resolve());
  const calls: MineJobInput[] = [];
  const d: HistoryDeps = {
    db: {} as DbClient,
    checkout: {
      checkout: () => Promise.resolve({ path: '/tmp/repo', head: 'a'.repeat(40), release }),
    },
    tenantOf: (id) => Promise.resolve(id === 7 ? 'inst_01JD8Y3A1B2C' : null),
    mine: (input) => {
      calls.push(input);
      return Promise.resolve({
        mode: input.mode,
        rewritten: false,
        stale: false,
        pairs: 3,
        result: {
          commits: [{}, {}],
          links: [{}],
          stats: { issueError: null },
          timings: { totalMs: 12.4 },
        },
      } as unknown as MineJobResult);
    },
    ...overrides,
  };
  return { d, calls, release };
}

const job = (data: object) => ({ id: '1', data }) as unknown as Job<never>;

describe('history processors', () => {
  it('mine-history mines incrementally up to untilSha in the installation tenant', async () => {
    const { d, calls, release } = deps();
    const out = await mineHistoryProcessor(d)(logger)(
      job({ repoId: 'repo_1', installationId: 7, untilSha: SHA }),
    );
    expect(out).toEqual({
      status: 'mined',
      mode: 'incremental',
      rewritten: false,
      stale: false,
      commits: 2,
      links: 1,
      pairs: 3,
      totalMs: 12,
    });
    expect(calls[0]).toMatchObject({
      installationId: 'inst_01JD8Y3A1B2C',
      repoId: 'repo_1',
      repoPath: '/tmp/repo',
      head: SHA,
      mode: 'incremental',
    });
    expect(release).toHaveBeenCalledOnce();
  });

  it('backfill-repo mines in full up to the checkout head', async () => {
    const { d, calls } = deps();
    await backfillHistoryProcessor(d)(logger)(job({ repoId: 'repo_1', installationId: 7 }));
    expect(calls[0]).toMatchObject({ head: 'a'.repeat(40), mode: 'full', trackStatus: false });
  });

  it('rejects unknown installations and invalid payloads, and releases the checkout on failure', async () => {
    const { d, release } = deps({ mine: () => Promise.reject(new Error('git failed')) });
    await expect(
      mineHistoryProcessor(d)(logger)(job({ repoId: 'repo_1', installationId: 8, untilSha: SHA })),
    ).rejects.toThrow('unknown installation 8');
    await expect(mineHistoryProcessor(d)(logger)(job({ repoId: 'nope' }))).rejects.toThrow();
    await expect(
      mineHistoryProcessor(d)(logger)(job({ repoId: 'repo_1', installationId: 7, untilSha: SHA })),
    ).rejects.toThrow('git failed');
    expect(release).toHaveBeenCalledOnce();
  });

  it('backfill-repo records the dashboard backfill state: running, progress, completed', async () => {
    const states: unknown[] = [];
    const { d } = deps({
      backfillState: (tenant, repoId, state) => {
        states.push({ tenant, repoId, ...state, at: undefined });
        return Promise.resolve();
      },
    });
    const attempt = (attemptsMade: number) =>
      ({
        id: '1',
        data: { repoId: 'repo_1', installationId: 7 },
        attemptsMade,
        opts: { attempts: 3 },
      }) as unknown as Job<never>;
    await backfillHistoryProcessor(d)(logger)(attempt(0));
    const at = { tenant: 'inst_01JD8Y3A1B2C', repoId: 'repo_1', at: undefined };
    expect(states).toEqual([
      { ...at, status: 'running' },
      { ...at, status: 'progress', progress: 0.3 },
      { ...at, status: 'completed' },
    ]);
    // A retry does not restart the clock; mine-history never records backfill state.
    states.length = 0;
    await backfillHistoryProcessor(d)(logger)(attempt(1));
    expect(states[0]).toMatchObject({ status: 'progress' });
    states.length = 0;
    await mineHistoryProcessor(d)(logger)(
      job({ repoId: 'repo_1', installationId: 7, untilSha: SHA }),
    );
    expect(states).toEqual([]);
  });

  it('backfill-repo records a failure only on the last attempt', async () => {
    const states: { status: string; error?: string }[] = [];
    const { d } = deps({
      mine: () => Promise.reject(new Error('git failed')),
      backfillState: (_t, _r, state) => {
        states.push(state);
        return Promise.resolve();
      },
    });
    const attempt = (attemptsMade: number) =>
      ({
        id: '1',
        data: { repoId: 'repo_1', installationId: 7 },
        attemptsMade,
        opts: { attempts: 2 },
      }) as unknown as Job<never>;
    await expect(backfillHistoryProcessor(d)(logger)(attempt(0))).rejects.toThrow('git failed');
    expect(states.map((s) => s.status)).toEqual(['running', 'progress']);
    states.length = 0;
    await expect(backfillHistoryProcessor(d)(logger)(attempt(1))).rejects.toThrow('git failed');
    expect(states.map((s) => s.status)).toEqual(['progress', 'failed']);
    // A fixed message for viewers; the raw error stays in the job and the logs.
    expect(states[1]).toMatchObject({ error: BACKFILL_ERRORS.mine });
  });
});
