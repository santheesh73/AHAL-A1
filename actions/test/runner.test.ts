import { describe, expect, it } from 'vitest';

import {
  coverageArgs,
  defaultCommand,
  detectRunner,
  isTestFile,
  runOnce,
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

describe('runOnce', () => {
  const node = process.execPath;
  const opts = (timeoutMs: number) => ({ cwd: process.cwd(), timeoutMs, env: process.env });

  it('reports success and the exit code', async () => {
    expect(await runOnce([node, '-e', ''], opts(10_000))).toEqual({ ok: true });
    expect(await runOnce([node, '-e', 'process.exit(3)'], opts(10_000))).toEqual({
      ok: false,
      reason: 'exit 3',
    });
  });

  it('times out even when a grandchild keeps running with inherited stdio', async () => {
    // The child starts a long-lived grandchild sharing its stdio, then hangs itself.
    const script = `require('child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'inherit' }); setTimeout(() => {}, 60000);`;
    const started = Date.now();
    expect(await runOnce([node, '-e', script], opts(500))).toEqual({
      ok: false,
      reason: 'timed out',
    });
    expect(Date.now() - started).toBeLessThan(5_000);
  });
});
