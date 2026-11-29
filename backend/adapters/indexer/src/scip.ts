// Runs scip-typescript as a child process with a timeout and a heap cap, sampling peak memory.
import { readFile, stat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

import { execa } from 'execa';

import { IndexerError } from './errors.js';

const require = createRequire(import.meta.url);

export type WorkspaceMode = 'pnpm' | 'yarn' | 'none';

export interface ScipRunOptions {
  cwd: string;
  output: string;
  workspaces: WorkspaceMode;
  inferTsconfig?: boolean;
  maxOldSpaceMb?: number;
  timeoutMs?: number;
  maxFileBytes?: string;
  /** Extra environment (e.g. package-manager shims on PATH). */
  env?: Record<string, string>;
}

export interface ScipRun {
  ok: boolean;
  exitCode: number | null;
  durationMs: number;
  /** Peak resident set size of the indexer process (VmHWM), sampled from /proc; null off Linux. */
  peakRssMb: number | null;
  indexBytes: number;
  timedOut: boolean;
  stderrTail: string;
}

export const scipTypescriptMain = () => {
  const pkg = require.resolve('@sourcegraph/scip-typescript/package.json');
  return join(dirname(pkg), 'dist/src/main.js');
};

/** Parses `VmHWM:   123456 kB` from /proc/<pid>/status into MB. */
export function parseVmHwm(status: string): number | null {
  const m = /^VmHWM:\s+(\d+)\s+kB/m.exec(status);
  return m ? Math.round(Number(m[1]) / 1024) : null;
}

export async function runScipTypescript(options: ScipRunOptions): Promise<ScipRun> {
  const args = [
    `--max-old-space-size=${options.maxOldSpaceMb ?? 8192}`,
    scipTypescriptMain(),
    'index',
    '--no-progress-bar',
    '--output',
    options.output,
  ];
  if (options.workspaces === 'pnpm') args.push('--pnpm-workspaces');
  if (options.workspaces === 'yarn') args.push('--yarn-workspaces');
  if (options.inferTsconfig) args.push('--infer-tsconfig');
  if (options.maxFileBytes) args.push('--max-file-byte-size', options.maxFileBytes);

  const started = performance.now();
  const child = execa(process.execPath, args, {
    cwd: options.cwd,
    timeout: options.timeoutMs ?? 60 * 60_000,
    reject: false,
    all: true,
    env: { COREPACK_ENABLE_DOWNLOAD_PROMPT: '0', NODE_OPTIONS: '', ...options.env },
  });
  let peakRssMb: number | null = null;
  const sample = async () => {
    if (!child.pid) return;
    try {
      const mb = parseVmHwm(await readFile(`/proc/${child.pid}/status`, 'utf8'));
      if (mb !== null) peakRssMb = Math.max(peakRssMb ?? 0, mb);
    } catch {
      // process gone or not Linux
    }
  };
  const timer = setInterval(() => void sample(), 250);
  let result;
  try {
    result = await child;
  } catch (cause) {
    throw new IndexerError('scip-typescript could not be started', { cwd: options.cwd }, { cause });
  } finally {
    clearInterval(timer);
  }
  const durationMs = performance.now() - started;
  const indexBytes = await stat(options.output).then(
    (s) => s.size,
    () => 0,
  );
  return {
    ok: result.exitCode === 0 && indexBytes > 0,
    exitCode: result.exitCode ?? null,
    durationMs,
    peakRssMb,
    indexBytes,
    timedOut: result.timedOut,
    stderrTail: (result.all ?? '').slice(-2000),
  };
}
