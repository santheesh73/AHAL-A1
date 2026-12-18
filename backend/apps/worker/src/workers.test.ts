import { describe, expect, it, vi } from 'vitest';

import type { Job } from '@ahal/queues';

import { jobInstallation, skipDeletedInstallations } from './workers.js';

describe('skipDeletedInstallations (B9 review)', () => {
  it('finds the installation of a payload, but never for installation events (a reinstall must run)', () => {
    expect(jobInstallation({ installationId: 5, repoId: 'repo_1' })).toBe(5);
    expect(jobInstallation({ event: { kind: 'pr_closed', installationId: 6 } })).toBe(6);
    expect(jobInstallation({ event: { kind: 'installation', installationId: 7 } })).toBeNull();
    expect(jobInstallation(null)).toBeNull();
  });

  it('skips jobs of deleted installations and runs the rest', async () => {
    const own = vi.fn(() => Promise.resolve({ status: 'completed' }));
    const run = skipDeletedInstallations(own, (id) => Promise.resolve(id === 9));
    expect(await run({ data: { installationId: 9 } } as Job)).toEqual({
      status: 'skipped',
      reason: 'installation deleted',
    });
    expect(own).not.toHaveBeenCalled();
    expect(await run({ data: { installationId: 8 } } as Job)).toEqual({ status: 'completed' });
    expect(await run({ data: { event: { kind: 'installation', installationId: 9 } } } as Job)).toEqual(
      { status: 'completed' },
    );
  });
});
