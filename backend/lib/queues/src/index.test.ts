import { describe, expect, it } from 'vitest';

import { DEFAULT_JOB_OPTIONS, JOB_PAYLOADS, QUEUE_MILESTONES, QUEUE_NAMES } from './index.js';

describe('@ahal/queues', () => {
  it('defines the six queues from the plan, each with a payload schema and a milestone', () => {
    expect(QUEUE_NAMES).toEqual([
      'analyze-pr',
      'backfill-repo',
      'mine-history',
      'index-commit',
      'ingest-ci',
      'track-outcomes',
    ]);
    for (const q of QUEUE_NAMES) {
      expect(JOB_PAYLOADS[q]).toBeDefined();
      expect(QUEUE_MILESTONES[q]).toMatch(/^B\d+$/);
    }
  });

  it('validates payloads', () => {
    const ok = {
      repoId: 'repo_01JD8Y6Q3W',
      installationId: 1,
      prNumber: 482,
      headSha: 'a'.repeat(40),
    };
    expect(JOB_PAYLOADS['analyze-pr'].safeParse(ok).success).toBe(true);
    expect(JOB_PAYLOADS['analyze-pr'].safeParse({ ...ok, headSha: 'short' }).success).toBe(false);
  });

  it('retries 5 times with exponential backoff', () => {
    expect(DEFAULT_JOB_OPTIONS.attempts).toBe(5);
    expect(DEFAULT_JOB_OPTIONS.backoff).toMatchObject({ type: 'exponential' });
  });
});
