import { describe, expect, it } from 'vitest';

import { reduceCoverage, repoPath, toRanges } from '../src/coverage-recorder/istanbul.js';

const loc = (a: number, b: number) => ({
  start: { line: a, column: 0 },
  end: { line: b, column: 1 },
});

describe('istanbul reducer', () => {
  it('merges lines into sorted inclusive ranges', () => {
    expect(toRanges([5, 1, 2, 3, 9, 10, 10, 0, -1, 2.5])).toEqual([
      [1, 3],
      [5, 5],
      [9, 10],
    ]);
    expect(toRanges([])).toEqual([]);
  });

  it('keeps repo-relative paths only', () => {
    expect(repoPath('/repo', '/repo/src/a.ts')).toBe('src/a.ts');
    expect(repoPath('/repo', 'src/a.ts')).toBe('src/a.ts');
    expect(repoPath('/repo', '/elsewhere/a.ts')).toBeNull();
    expect(repoPath('/repo', '/repo/node_modules/x/index.js')).toBeNull();
    expect(repoPath('/repo', '/repo')).toBeNull();
  });

  it('reduces Vitest/Jest coverage-final.json to executed lines per source file', () => {
    const coverage = {
      '/repo/src/b.ts': {
        path: '/repo/src/b.ts',
        statementMap: { 0: loc(1, 1), 1: loc(3, 5), 2: loc(8, 8) },
        s: { 0: 1, 1: 2, 2: 0 },
      },
      '/repo/src/a.ts': { path: '/repo/src/a.ts', statementMap: { 0: loc(2, 2) }, s: { 0: 1 } },
      '/repo/src/never.ts': {
        path: '/repo/src/never.ts',
        statementMap: { 0: loc(1, 1) },
        s: { 0: 0 },
      },
      '/repo/test/b.test.ts': {
        path: '/repo/test/b.test.ts',
        statementMap: { 0: loc(1, 1) },
        s: { 0: 1 },
      },
      '/repo/node_modules/dep/index.js': { statementMap: { 0: loc(1, 1) }, s: { 0: 1 } },
    };
    expect(reduceCoverage(coverage, '/repo', 'test/b.test.ts')).toEqual([
      { testFile: 'test/b.test.ts', file: 'src/a.ts', ranges: [[2, 2]] },
      {
        testFile: 'test/b.test.ts',
        file: 'src/b.ts',
        ranges: [
          [1, 1],
          [3, 5],
        ],
      },
    ]);
    expect(reduceCoverage(null, '/repo', 't')).toEqual([]);
    expect(reduceCoverage({ x: { s: { 0: 1 } } }, '/repo', 't')).toEqual([]);
  });
});

describe('istanbul reducer on Jest output', () => {
  it('reads Jest’s coverage-final.json shape (relative-free absolute keys, fnMap/branchMap, hash)', () => {
    const jest = {
      '/w/repo/lib/price.js': {
        path: '/w/repo/lib/price.js',
        statementMap: {
          '0': { start: { line: 1, column: 0 }, end: { line: 3, column: 1 } },
          '1': { start: { line: 2, column: 2 }, end: { line: 2, column: 20 } },
          '2': { start: { line: 5, column: 0 }, end: { line: 5, column: 30 } },
        },
        fnMap: { '0': { name: 'price', decl: {}, loc: {}, line: 1 } },
        branchMap: {},
        s: { '0': 1, '1': 1, '2': 0 },
        f: { '0': 1 },
        b: {},
        _coverageSchema: '1a1c01bbd47fc00a2c39e90264f33305004495a9',
        hash: 'abc',
      },
    };
    expect(reduceCoverage(jest, '/w/repo', 'lib/__tests__/price.js')).toEqual([
      { testFile: 'lib/__tests__/price.js', file: 'lib/price.js', ranges: [[1, 3]] },
    ]);
  });
});
