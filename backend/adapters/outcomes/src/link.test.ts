import { describe, expect, it } from 'vitest';

import type { OutcomeFacts, RunFact } from '@ahal/db';

import { CI_SETTLE_MS, linkOutcomes, needsBranchHead } from './link.js';

const sha = (c: string) => c.repeat(40);
const run = (over: Partial<RunFact> & Pick<RunFact, 'id' | 'headSha'>): RunFact => ({
  workflowName: 'CI',
  attempt: 1,
  conclusion: 'failure',
  completedAt: '2026-12-02T00:00:00.000Z',
  onDefaultBranch: true,
  failedJobs: ['test'],
  ...over,
});

const facts = (over: Partial<OutcomeFacts> = {}): OutcomeFacts => ({
  window: {
    predictionId: 'pred_X',
    prId: 'pr_X',
    mergeSha: sha('c'),
    mergedAt: '2026-12-01T00:00:00.000Z',
    closesAt: '2026-12-15T00:00:00.000Z',
    closedAt: null,
    headMatches: true,
    pendingReason: null,
  },
  repoId: 'repo_X',
  prNumber: 7,
  predictedHead: sha('a'),
  headRuns: [],
  postMergeCommits: [
    { sha: sha('c'), position: 0 },
    { sha: sha('d'), position: 1 },
  ],
  postMergeRuns: [],
  bugLinks: [],
  history: { headSha: sha('f'), headSeq: 20, headCommittedAt: '2026-12-20T00:00:00.000Z' },
  ...over,
});
const BEFORE = Date.parse('2026-12-05T00:00:00Z');
const AFTER = Date.parse('2026-12-16T00:00:00Z');

describe('linkOutcomes', () => {
  it('links failed PR-head and post-merge runs, with positions; passing and PR runs are not post-merge', () => {
    const d = linkOutcomes(
      facts({
        headRuns: [
          run({ id: 1, headSha: sha('a'), onDefaultBranch: false }),
          run({ id: 2, headSha: sha('a'), onDefaultBranch: false, conclusion: 'success' }),
          run({ id: 3, headSha: sha('a'), onDefaultBranch: false, conclusion: 'timed_out' }),
          run({ id: 4, headSha: sha('a'), onDefaultBranch: false, conclusion: 'cancelled' }),
        ],
        postMergeRuns: [
          run({ id: 10, headSha: sha('d') }),
          run({ id: 11, headSha: sha('c'), conclusion: 'success' }),
          run({ id: 12, headSha: sha('d'), onDefaultBranch: false }),
        ],
      }),
      { now: BEFORE },
    );
    expect(d).toEqual({
      close: false,
      pendingReason: null,
      outcomes: [
        expect.objectContaining({
          type: 'ci_fail',
          phase: 'post_merge',
          ref: '10',
          detail: expect.objectContaining({ position: 1, sha: sha('d') }),
        }),
        expect.objectContaining({ type: 'ci_fail', phase: 'pr_head', ref: '1' }),
        expect.objectContaining({
          type: 'ci_fail',
          phase: 'pr_head',
          ref: '3',
          detail: expect.objectContaining({ conclusion: 'timed_out' }),
        }),
      ],
    });
  });

  it('groups bug links per fix and method: files and inducing commits merged, earliest known, best confidence', () => {
    const link = { fixSha: sha('e'), method: 'szz' as const, knownAt: '2026-12-04T00:00:00.000Z' };
    const d = linkOutcomes(
      facts({
        bugLinks: [
          { ...link, inducingSha: sha('c'), confidence: 'low', files: ['b.ts'] },
          {
            ...link,
            inducingSha: sha('9'),
            confidence: 'high',
            files: ['a.ts', 'b.ts'],
            knownAt: '2026-12-03T00:00:00.000Z',
          },
          { ...link, method: 'revert', inducingSha: sha('c'), confidence: 'high', files: ['a.ts'] },
        ],
      }),
      { now: BEFORE },
    );
    expect(d.outcomes).toEqual([
      {
        type: 'revert',
        phase: 'post_merge',
        ref: sha('e'),
        files: ['a.ts'],
        observedAt: '2026-12-04T00:00:00.000Z',
        detail: { confidence: 'high', inducing: [sha('c')] },
      },
      {
        type: 'szz',
        phase: 'post_merge',
        ref: sha('e'),
        files: ['a.ts', 'b.ts'],
        observedAt: '2026-12-03T00:00:00.000Z',
        detail: { confidence: 'high', inducing: [sha('9'), sha('c')] },
      },
    ]);
  });

  it('closes only when due and history covers the window, or nothing was pushed since', () => {
    // Due, but CI on the window's last commits gets CI_SETTLE_MS to arrive first.
    const closesAt = Date.parse('2026-12-15T00:00:00.000Z');
    expect(linkOutcomes(facts(), { now: closesAt + CI_SETTLE_MS - 1 })).toMatchObject({
      close: false,
      pendingReason: null,
    });
    expect(linkOutcomes(facts(), { now: closesAt + CI_SETTLE_MS })).toMatchObject({ close: true });
    expect(linkOutcomes(facts(), { now: AFTER })).toMatchObject({
      close: true,
      pendingReason: null,
    });
    const behind = facts({
      history: { headSha: sha('f'), headSeq: 9, headCommittedAt: '2026-12-10T00:00:00.000Z' },
    });
    expect(needsBranchHead(behind, AFTER)).toBe(true);
    expect(needsBranchHead(behind, BEFORE)).toBe(false);
    expect(needsBranchHead(facts(), AFTER)).toBe(false);
    expect(linkOutcomes(behind, { now: AFTER })).toMatchObject({
      close: false,
      pendingReason: 'history_behind',
    });
    expect(linkOutcomes(behind, { now: AFTER, defaultBranchHead: sha('1') })).toMatchObject({
      close: false,
      pendingReason: 'history_behind',
    });
    expect(linkOutcomes(behind, { now: AFTER, defaultBranchHead: sha('f') })).toMatchObject({
      close: true,
    });
    expect(linkOutcomes(facts({ history: null }), { now: AFTER })).toMatchObject({
      close: false,
      pendingReason: 'history_missing',
    });
  });

  it('is deterministic: input order does not change the result', () => {
    const runs = [1, 2, 3].map((id) => run({ id, headSha: sha('d') }));
    const a = linkOutcomes(facts({ postMergeRuns: runs }), { now: BEFORE });
    const b = linkOutcomes(facts({ postMergeRuns: [...runs].reverse() }), { now: BEFORE });
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });
});
