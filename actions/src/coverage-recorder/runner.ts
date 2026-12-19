// Test discovery and the per-file coverage run. Each test file runs alone, so the coverage written is exactly what that
// file executed. Commands are argv arrays (no shell); a failing or timed-out test file is skipped and counted.
import { execFile } from 'node:child_process';

export type Runner = 'vitest' | 'jest';

/** Test files as Vitest's and Jest's default globs name them. */
const TEST_FILE = /(^|\/)(__tests__\/.+|[^/]+\.(test|spec))\.(c|m)?[jt]sx?$/;

export const isTestFile = (path: string) =>
  TEST_FILE.test(path) && !path.split('/').includes('node_modules');

/** `vitest` or `jest` from package.json's dependencies (Vitest wins when both are listed), or null. */
export function detectRunner(packageJson: unknown): Runner | null {
  const p = (packageJson ?? {}) as Record<string, Record<string, string> | undefined>;
  const deps = { ...p.dependencies, ...p.devDependencies, ...p.peerDependencies };
  if ('vitest' in deps) return 'vitest';
  if ('jest' in deps || 'ts-jest' in deps || 'babel-jest' in deps) return 'jest';
  return null;
}

/** Splits a command input on whitespace (quotes are not interpreted: no shell is involved). */
export const splitCommand = (command: string): string[] =>
  command.trim().split(/\s+/).filter(Boolean);

export const defaultCommand = (runner: Runner) =>
  runner === 'vitest' ? 'npx vitest run' : 'npx jest';

/** argv for one test file's coverage run, writing coverage-final.json into `outDir`. */
export function coverageArgs(
  runner: Runner,
  command: string[],
  file: string,
  outDir: string,
): string[] {
  return runner === 'vitest'
    ? [
        ...command,
        file,
        '--coverage.enabled=true',
        '--coverage.reporter=json',
        `--coverage.reportsDirectory=${outDir}`,
        '--coverage.clean=true',
      ]
    : [
        ...command,
        '--runTestsByPath',
        file,
        '--coverage',
        '--coverageReporters=json',
        `--coverageDirectory=${outDir}`,
        '--ci',
      ];
}

export interface RunResult {
  ok: boolean;
  /** Short reason for a failed run (exit code or timeout); never the test output. */
  reason?: string;
}

export function runOnce(
  argv: string[],
  options: { cwd: string; timeoutMs: number; env: NodeJS.ProcessEnv },
): Promise<RunResult> {
  const [cmd, ...args] = argv;
  return new Promise((resolve) => {
    execFile(
      cmd!,
      args,
      {
        cwd: options.cwd,
        timeout: options.timeoutMs,
        env: options.env,
        maxBuffer: 64 * 1024 * 1024,
      },
      (err) => {
        if (!err) return resolve({ ok: true });
        const e = err as NodeJS.ErrnoException & { killed?: boolean; code?: number | string };
        resolve({
          ok: false,
          reason: e.killed ? 'timed out' : `exit ${String(e.code ?? 'error')}`,
        });
      },
    );
  });
}
