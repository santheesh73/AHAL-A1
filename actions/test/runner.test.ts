import { describe, expect, it } from 'vitest';

import {
  coverageArgs,
  defaultCommand,
  detectRunner,
  isTestFile,
  splitCommand,
} from '../src/coverage-recorder/runner.js';

describe('runner', () => {
  it('detects Vitest before Jest from package.json', () => {
    expect(detectRunner({ devDependencies: { vitest: '5' } })).toBe('vitest');
    expect(detectRunner({ devDependencies: { jest: '30', vitest: '5' } })).toBe('vitest');
    expect(detectRunner({ dependencies: { 'ts-jest': '29' } })).toBe('jest');
    expect(detectRunner({})).toBeNull();
    expect(detectRunner(null)).toBeNull();
  });

  it('finds test files by the runners’ default globs', () => {
    for (const f of ['a.test.ts', 'src/x.spec.tsx', 'src/__tests__/y.ts', 'lib/z.test.mjs'])
      expect(isTestFile(f), f).toBe(true);
    for (const f of ['src/a.ts', 'testing/a.ts', 'node_modules/p/a.test.js', 'a.test.md'])
      expect(isTestFile(f), f).toBe(false);
  });

  it('builds per-file coverage argv without a shell', () => {
    expect(splitCommand('  pnpm  exec vitest run ')).toEqual(['pnpm', 'exec', 'vitest', 'run']);
    expect(
      coverageArgs('vitest', splitCommand(defaultCommand('vitest')), 'a.test.ts', '/tmp/c'),
    ).toEqual([
      'npx',
      'vitest',
      'run',
      'a.test.ts',
      '--coverage.enabled=true',
      '--coverage.reporter=json',
      '--coverage.reportsDirectory=/tmp/c',
      '--coverage.clean=true',
    ]);
    expect(coverageArgs('jest', ['npx', 'jest'], 'a.test.ts', '/tmp/c')).toEqual([
      'npx',
      'jest',
      '--runTestsByPath',
      'a.test.ts',
      '--coverage',
      '--coverageReporters=json',
      '--coverageDirectory=/tmp/c',
      '--ci',
    ]);
  });
});
