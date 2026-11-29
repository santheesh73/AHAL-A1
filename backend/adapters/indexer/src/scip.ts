// Runs scip-typescript as a child process with a timeout, a heap cap and an allowlisted environment,
// sampling peak memory. Projects are passed explicitly: no package manager is invoked to list workspaces,
// so indexing never executes repository-controlled tools.
import { readFile, stat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

import { execa } from 'execa';

import { childEnv } from './env.js';
import { IndexerError } from './errors.js';

const require = createRequire(import.meta.url);

export interface ScipRunOptions {
  cwd: string;
  output: string;
  /** Repo-relative directories that contain a tsconfig.json; empty = the repo root. */
  projects: readonly string[];
  maxOldSpaceMb?: number;
  timeoutMs?: number;
  /** Files larger than this are skipped by the indexer (their failures become parse_timeout). */
  maxFileBytes?: string;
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

export const SCIP_MAX_FILE_BYTES = '1mb';

export async function runScipTypescript(options: ScipRunOptions): Promise<ScipRun> {
  const args = [
    `--max-old-space-size=${options.maxOldSpaceMb ?? 8192}`,
    scipTypescriptMain(),
    'index',
    '--no-progress-bar',
    '--max-file-byte-size',
    options.maxFileBytes ?? SCIP_MAX_FILE_BYTES,
    '--output',
    options.output,
    ...options.projects.filter((p) => !p.startsWith('-') && !p.includes('..')),
  ];
  const started = performance.now();
  const child = execa(process.execPath, args, {
    cwd: options.cwd,
    timeout: options.timeoutMs ?? 60 * 60_000,
    reject: false,
    all: true,
    extendEnv: false,
    env: childEnv({ NODE_OPTIONS: '' }),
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
    // scip-typescript writes its output incrementally: a non-zero exit or timeout means a partial index.
    ok: result.exitCode === 0 && !result.timedOut && indexBytes > 0,
    exitCode: result.exitCode ?? null,
    durationMs,
    peakRssMb,
    indexBytes,
    timedOut: result.timedOut,
    stderrTail: (result.all ?? '').slice(-2000),
  };
}
