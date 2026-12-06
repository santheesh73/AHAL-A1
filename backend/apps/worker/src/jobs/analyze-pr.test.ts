import { describe, expect, it } from 'vitest';

import { PredictionIdSchema } from '@ahal/contracts';

import { gitRemoteFor } from '../github/mirror.js';
import { predictionIdFor, statusOf } from './analyze-pr.js';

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
});
