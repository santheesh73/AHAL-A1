import type { Job } from 'bullmq';
import { pino } from 'pino';
import { describe, expect, it, vi } from 'vitest';

import type { DbClient } from '@ahal/db';
import type { MineJobInput, MineJobResult } from '@ahal/history';

import { backfillHistoryProcessor, mineHistoryProcessor, type HistoryDeps } from './history.js';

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
    expect(calls[0]).toMatchObject({ head: 'a'.repeat(40), mode: 'full' });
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
});
