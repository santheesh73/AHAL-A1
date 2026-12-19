// Test discovery and the per-file coverage run. Each test file runs alone, so the coverage written is exactly what that
// file executed. Commands are argv arrays (no shell); a failing or timed-out test file is skipped and counted.
import { spawn } from 'node:child_process';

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

/**
 * Runs one test file. Output is discarded (`stdio: 'ignore'`), so a grandchild that outlives the run (a globalSetup
 * server, Jest workers) cannot hold a pipe open; on timeout the whole process group is killed. Resolves on exit.
 */
export function runOnce(
  argv: string[],
  options: { cwd: string; timeoutMs: number; env: NodeJS.ProcessEnv },
): Promise<RunResult> {
  const [cmd, ...args] = argv;
  return new Promise((resolve) => {
    let timedOut = false;
    let settled = false;
    const done = (r: RunResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(r);
    };
    const child = spawn(cmd!, args, {
      cwd: options.cwd,
      env: options.env,
      stdio: 'ignore',
      detached: process.platform !== 'win32',
    });
    const killGroup = (signal: NodeJS.Signals) => {
      try {
        if (child.pid !== undefined && process.platform !== 'win32')
          process.kill(-child.pid, signal);
        else child.kill(signal);
      } catch {
        // already gone
      }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      killGroup('SIGTERM');
      // A process that ignores SIGTERM gets SIGKILL; the run is reported as timed out either way.
      setTimeout(() => {
        killGroup('SIGKILL');
        done({ ok: false, reason: 'timed out' });
      }, 5_000).unref();
    }, options.timeoutMs);
    child.on('error', (e) => done({ ok: false, reason: e.message }));
    child.on('exit', (code, signal) => {
      if (timedOut) return done({ ok: false, reason: 'timed out' });
      // Leftover grandchildren of a finished run are not ours to keep.
      killGroup('SIGKILL');
      done(code === 0 ? { ok: true } : { ok: false, reason: `exit ${code ?? signal ?? 'error'}` });
    });
  });
}
