import type { Job } from 'bullmq';
import { pino } from 'pino';
import { describe, expect, it, vi } from 'vitest';

import { stubProcessor } from './stub.js';

describe('stub processors', () => {
  it('validate the payload, log the milestone and complete', async () => {
    const logger = pino({ level: 'silent' });
    const info = vi.spyOn(logger, 'info');
    const job = {
      id: '1',
      data: { repoId: 'repo_01JD8Y6Q3W', installationId: 1, sha: 'a'.repeat(40) },
    } as unknown as Job<never>;
    await expect(stubProcessor('index-commit')(logger)(job)).resolves.toEqual({
      status: 'stub',
      queue: 'index-commit',
      milestone: 'B2',
    });
    expect(info).toHaveBeenCalledWith(
      { queue: 'index-commit', jobId: '1' },
      'index-commit job received — implemented in B2',
    );
  });

  it('reject invalid payloads (so BullMQ retries / fails them)', async () => {
    const job = { id: '2', data: { repoId: 'nope' } } as unknown as Job<never>;
    await expect(stubProcessor('index-commit')(pino({ level: 'silent' }))(job)).rejects.toThrow();
  });
});
