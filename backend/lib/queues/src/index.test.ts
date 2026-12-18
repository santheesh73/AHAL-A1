import { describe, expect, it } from 'vitest';

import {
  analyzePrJobId,
  DEFAULT_JOB_OPTIONS,
  JOB_PAYLOADS,
  latestHeadKey,
  QUEUE_MILESTONES,
  QUEUE_NAMES,
} from './index.js';

describe('@ahal/queues', () => {
  it('defines the queues from the plan plus github-sync (B6), each with a payload schema and a milestone', () => {
    expect(QUEUE_NAMES).toEqual([
      'analyze-pr',
      'backfill-repo',
      'mine-history',
      'index-commit',
      'ingest-ci',
      'track-outcomes',
      'github-sync',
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
      baseSha: 'b'.repeat(40),
      repo: { githubRepoId: 7, fullName: 'acme/web' },
      receivedAt: 0,
    };
    expect(JOB_PAYLOADS['analyze-pr'].safeParse(ok).success).toBe(true);
    expect(JOB_PAYLOADS['analyze-pr'].safeParse({ ...ok, headSha: 'short' }).success).toBe(false);
    const sync = {
      deliveryId: 'd-1',
      event: {
        kind: 'installation',
        action: 'created',
        installationId: 9,
        accountLogin: 'acme',
        repos: [],
      },
    };
    expect(JOB_PAYLOADS['github-sync'].safeParse(sync).success).toBe(true);
    expect(
      JOB_PAYLOADS['github-sync'].safeParse({ ...sync, event: { ...sync.event, kind: 'nope' } })
        .success,
    ).toBe(false);
  });

  it('names one analyze-pr job per head without ":" (BullMQ forbids it in custom IDs)', () => {
    const id = analyzePrJobId('repo_0000017HWD', 12, 'c'.repeat(40));
    expect(id).toBe(`repo_0000017HWD.12.${'c'.repeat(40)}`);
    expect(id).not.toContain(':');
    expect(latestHeadKey('repo_0000017HWD', 12)).toBe('ahal:latest:repo_0000017HWD:12');
  });

  it('retries 5 times with exponential backoff', () => {
    expect(DEFAULT_JOB_OPTIONS.attempts).toBe(5);
    expect(DEFAULT_JOB_OPTIONS.backoff).toMatchObject({ type: 'exponential' });
  });
});

describe('dead letters', () => {
  it('a failure is final when attempts are exhausted or the error is unrecoverable', async () => {
    const { finalFailure, UnrecoverableError, deadLetterId } = await import('./index.js');
    const job = (attemptsMade: number) => ({ attemptsMade, opts: { attempts: 3 } });
    expect(finalFailure(job(1), new Error('x'))).toBeNull();
    expect(finalFailure(job(3), new Error('x'))).toBe('exhausted');
    expect(finalFailure(job(1), new UnrecoverableError('x'))).toBe('unrecoverable');
    expect(finalFailure({ attemptsMade: 1, opts: {} }, new Error('x'))).toBe('exhausted');
    expect(deadLetterId('analyze-pr', 'repo_1.7.abc', 2)).toBe('analyze-pr.repo_1.7.abc.2');
  });
});

describe('dead-letter payloads (B9 review)', () => {
  it('drop PR display fields and still parse as their job payload', async () => {
    const { stripDisplayFields, deadLetterInstallation, JOB_PAYLOADS: P } = await import('./index.js');
    const job = {
      repoId: 'repo_01',
      installationId: 42,
      prNumber: 7,
      headSha: 'a'.repeat(40),
      baseSha: 'b'.repeat(40),
      repo: { githubRepoId: 9, fullName: 'acme/web' },
      receivedAt: 1,
      prMeta: { title: 'secret plan', url: 'u', authorLogin: 'alice', baseRef: 'main' },
    };
    const stripped = stripDisplayFields(job) as Record<string, unknown>;
    expect(stripped.prMeta).toBeUndefined();
    expect(P['analyze-pr'].safeParse(stripped).success).toBe(true);
    expect(deadLetterInstallation({ data: stripped })).toBe(42);

    const sync = {
      deliveryId: 'd',
      event: {
        kind: 'pr_closed',
        installationId: 43,
        repo: { githubRepoId: 9, fullName: 'acme/web' },
        prNumber: 7,
        headSha: 'a'.repeat(40),
        merged: false,
        mergedAt: null,
        updatedAt: '2026-12-10T00:00:00Z',
        meta: { title: 'secret plan', url: 'u', authorLogin: 'alice', baseRef: 'main' },
      },
    };
    const s2 = stripDisplayFields(sync) as { event: Record<string, unknown> };
    expect(s2.event.meta).toBeUndefined();
    expect(P['github-sync'].safeParse(s2).success).toBe(true);
    expect(deadLetterInstallation({ data: s2 })).toBe(43);
    expect(deadLetterInstallation({ data: null })).toBeNull();
  });
});
