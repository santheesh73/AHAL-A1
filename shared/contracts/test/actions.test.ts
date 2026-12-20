import { describe, expect, it } from 'vitest';

import {
  CoverageUploadRequestSchema,
  RepoRelativePathSchema,
  SelectedTestsResponseSchema,
} from '../src/index.js';

const SHA = 'a'.repeat(40);

describe('S05 coverage upload schema', () => {
  const entry = {
    testFile: 'test/a.test.ts',
    file: 'src/a.ts',
    ranges: [
      [1, 3],
      [5, 5],
    ],
  };

  it('accepts a minimal upload', () => {
    expect(
      CoverageUploadRequestSchema.safeParse({ v: 1, sha: SHA, runner: 'vitest', entries: [entry] })
        .success,
    ).toBe(true);
  });

  it.each(['/etc/passwd', '../x.ts', 'a/../b.ts', 'a/./b.ts', 'a\\b.ts', 'a//b.ts', ''])(
    'rejects the path %j',
    (p) => expect(RepoRelativePathSchema.safeParse(p).success).toBe(false),
  );

  it('rejects unsorted, overlapping or inverted ranges', () => {
    for (const ranges of [
      [
        [5, 6],
        [1, 2],
      ],
      [
        [1, 4],
        [4, 6],
      ],
      [[3, 1]],
      [],
    ]) {
      expect(
        CoverageUploadRequestSchema.safeParse({
          v: 1,
          sha: SHA,
          runner: 'jest',
          entries: [{ ...entry, ranges }],
        }).success,
      ).toBe(false);
    }
  });

  it('rejects an empty upload and line numbers beyond a Postgres integer', () => {
    const req = (entries: unknown[]) =>
      CoverageUploadRequestSchema.safeParse({ v: 1, sha: SHA, runner: 'vitest', entries }).success;
    expect(req([])).toBe(false);
    expect(req([{ ...entry, ranges: [[1, 2_147_483_647]] }])).toBe(true);
    expect(req([{ ...entry, ranges: [[1, 2_147_483_648]] }])).toBe(false);
  });

  it('rejects unknown fields and versions', () => {
    expect(
      CoverageUploadRequestSchema.safeParse({ v: 2, sha: SHA, runner: 'vitest', entries: [] })
        .success,
    ).toBe(false);
    expect(
      CoverageUploadRequestSchema.safeParse({
        v: 1,
        sha: SHA,
        runner: 'vitest',
        entries: [{ ...entry, source: 'x' }],
      }).success,
    ).toBe(false);
  });
});

describe('S06 selected tests schema', () => {
  it('only carries files and a command when selected', () => {
    const base = { reason: 'x', runner: 'vitest' as const };
    expect(
      SelectedTestsResponseSchema.safeParse({
        ...base,
        mode: 'selected',
        command: 'c',
        files: ['a'],
      }).success,
    ).toBe(true);
    expect(
      SelectedTestsResponseSchema.safeParse({ ...base, mode: 'all', command: 'c', files: [] })
        .success,
    ).toBe(false);
    expect(
      SelectedTestsResponseSchema.safeParse({
        ...base,
        mode: 'pending',
        command: null,
        files: ['a'],
      }).success,
    ).toBe(false);
    expect(
      SelectedTestsResponseSchema.safeParse({
        ...base,
        runner: 'unknown',
        mode: 'selected',
        command: 'c',
        files: [],
      }).success,
    ).toBe(false);
  });
});
