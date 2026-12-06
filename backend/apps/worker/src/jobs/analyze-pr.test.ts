import { describe, expect, it } from 'vitest';

import { PredictionIdSchema } from '@ahal/contracts';

import { gitRemoteFor } from '../github/mirror.js';
import { isCurrentHead, predictionIdFor, statusOf } from './analyze-pr.js';

const clean = {
  warnings: [],
  unresolved: {
    count: 0,
    samples: [],
    byReason: {
      dynamic_import: 0,
      eval: 0,
      computed_call: 0,
      untyped_any: 0,
      parse_timeout: 0,
      unsupported_syntax: 0,
    },
  },
};

describe('analyze-pr helpers', () => {
  it('derives the prediction ID from the PR and the input hash only', () => {
    const hash = `sha256:${'ab'.repeat(32)}`;
    const a = predictionIdFor('pr_0000017HWD0001A3', hash);
    expect(PredictionIdSchema.safeParse(a).success).toBe(true);
    expect(predictionIdFor('pr_0000017HWD0001A3', hash)).toBe(a);
    expect(predictionIdFor('pr_0000017HWD0001A4', hash)).not.toBe(a);
    expect(predictionIdFor('pr_0000017HWD0001A3', `sha256:${'cd'.repeat(32)}`)).not.toBe(a);
  });

  it('marks over-budget, semantic failures, parse timeouts and high UNRESOLVED', () => {
    expect(statusOf(clean, false, false)).toBe('completed');
    expect(statusOf(clean, true, true)).toBe('over_budget');
    expect(statusOf(clean, false, true)).toBe('partial');
    expect(
      statusOf(
        {
          ...clean,
          unresolved: {
            ...clean.unresolved,
            byReason: { ...clean.unresolved.byReason, parse_timeout: 1 },
          },
        },
        false,
        false,
      ),
    ).toBe('partial');
    expect(
      statusOf({ ...clean, warnings: [{ code: 'high_unresolved', message: 'x' }] }, false, false),
    ).toBe('partial');
    expect(
      statusOf({ ...clean, warnings: [{ code: 'low_history', message: 'x' }] }, false, false),
    ).toBe('completed');
  });

  it('builds token-free clone URLs for github.com and Enterprise Server', () => {
    expect(gitRemoteFor('https://api.github.com')('octo/hello')).toBe(
      'https://github.com/octo/hello.git',
    );
    expect(gitRemoteFor('https://ghe.example.com/api/v3')('octo/hello')).toBe(
      'https://ghe.example.com/octo/hello.git',
    );
  });

  it('decides the current head from the latest-head key, asking GitHub only when it is ambiguous', async () => {
    const [a, b] = ['a'.repeat(40), 'b'.repeat(40)];
    let asked = 0;
    const github =
      (head: string, open = true) =>
      () => {
        asked++;
        return Promise.resolve({ headSha: head, open });
      };
    expect(await isCurrentHead(null, a, github(b))).toBe(true);
    expect(await isCurrentHead({ sha: a, updatedAt: 'x' }, a, github(b))).toBe(true);
    expect(await isCurrentHead({ sha: b, updatedAt: 'x' }, a, github(a))).toBe(false);
    expect(await isCurrentHead({ sha: 'closed', updatedAt: 'x' }, a, github(a))).toBe(false);
    expect(asked).toBe(0);
    const tie = { sha: b, updatedAt: 'x', ambiguous: true };
    expect(await isCurrentHead(tie, a, github(a))).toBe(true);
    expect(await isCurrentHead(tie, b, github(a))).toBe(false);
    expect(await isCurrentHead(tie, a, github(a, false))).toBe(false); // closed meanwhile
    expect(asked).toBe(3);
  });
});
