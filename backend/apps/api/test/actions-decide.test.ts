import { describe, expect, it } from 'vitest';

import { SelectedTestsResponseSchema, type TestSelection } from '@ahal/contracts';

import { decideSelection, newCoverageUploadId } from '../src/routes/actions.js';

const tests = (over: Partial<TestSelection> = {}): TestSelection => ({
  selected: [
    { testId: 'b.test.ts', file: 'b.test.ts', name: null, via: 'coverage' },
    { testId: 'a.test.ts', file: 'a.test.ts', name: null, via: 'static' },
  ],
  selectedCount: 2,
  totalTestFiles: 10,
  command: 'pnpm vitest run a.test.ts b.test.ts',
  runner: 'vitest',
  estMinutesSaved: null,
  narrowedFrom: null,
  ...over,
});
const ok = { eligible: true, reason: null };
const done = (status = 'completed', t = tests()) =>
  ({ state: 'completed', predictionId: 'pred_0000000001', report: { status, tests: t } }) as const;

describe('S06 decision', () => {
  const cases: [string, Parameters<typeof decideSelection>[0], string, RegExp][] = [
    ['enforcement off', { enforce: false, gate: ok, analysis: done() }, 'all', /off/],
    [
      'gate not met',
      {
        enforce: true,
        gate: { eligible: false, reason: 'Test-selection recall 0.91 < 0.95' },
        analysis: done(),
      },
      'all',
      /gate not met: Test-selection recall 0.91/,
    ],
    [
      'no analysis yet',
      { enforce: true, gate: ok, analysis: { state: 'none' } },
      'pending',
      /no analysis/,
    ],
    ['running', { enforce: true, gate: ok, analysis: { state: 'running' } }, 'pending', /running/],
    ['failed', { enforce: true, gate: ok, analysis: { state: 'failed' } }, 'all', /failed/],
    [
      'superseded',
      { enforce: true, gate: ok, analysis: { state: 'superseded' } },
      'all',
      /superseded/,
    ],
    [
      'over budget',
      {
        enforce: true,
        gate: ok,
        analysis: { state: 'over_budget', predictionId: null, report: null },
      },
      'all',
      /budget/,
    ],
    ['partial report', { enforce: true, gate: ok, analysis: done('partial') }, 'all', /partial/],
    [
      'unknown runner',
      { enforce: true, gate: ok, analysis: done('completed', tests({ runner: 'unknown' })) },
      'all',
      /runner unknown/,
    ],
    [
      'nothing selected',
      {
        enforce: true,
        gate: ok,
        analysis: done('completed', tests({ selected: [], selectedCount: 0 })),
      },
      'all',
      /no tests selected/,
    ],
  ];
  it.each(cases)('%s', (_name, input, mode, reason) => {
    const r = decideSelection(input);
    expect(SelectedTestsResponseSchema.parse(r)).toEqual(r);
    expect(r.mode).toBe(mode);
    expect(r.reason).toMatch(reason);
  });

  it('selects the sorted, distinct test files with the command only when everything holds', () => {
    expect(decideSelection({ enforce: true, gate: ok, analysis: done() })).toEqual({
      mode: 'selected',
      reason: 'enforced: 2 of 10 test files',
      runner: 'vitest',
      command: 'pnpm vitest run a.test.ts b.test.ts',
      files: ['a.test.ts', 'b.test.ts'],
    });
  });

  it('mints cov_ IDs that match the contract', () => {
    expect(newCoverageUploadId(new Date('2026-12-19T00:00:00Z'))).toMatch(
      /^cov_[0-9A-HJKMNP-TV-Z]{26}$/,
    );
  });
});
