// T1 runner (kickoff §B5, ADR 0015): for one PR, check the head out into a throwaway worktree, install with the
// repository's own package manager (lifecycle scripts off), add Stryker 10.1.1 to that checkout only, time one plain
// vitest run, mutate the PR's changed symbols with per-test coverage, and turn Stryker's JSON report into T1 labels.
// Process execution and the file system are injected. A failed step becomes an outcome; a malformed package.json
// or Stryker report throws, and the CLI records that PR as failed.
import type { GraphSnapshot } from '@ahal/core-graph';

import {
  mutateRanges,
  parseMutationReport,
  structuralLabels,
  vitestDurations,
  type ChangedSymbol,
} from './report.js';
import type { MutantCounts, T1Outcome } from './types.js';

export const STRYKER_VERSION = '10.1.1';
export const STRYKER_PACKAGES = [
  `@stryker-mutator/core@${STRYKER_VERSION}`,
  `@stryker-mutator/vitest-runner@${STRYKER_VERSION}`,
];
export const T1_TIMEOUTS = { installMs: 15 * 60_000, suiteMs: 15 * 60_000, strykerMs: 30 * 60_000 };

export interface ExecResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}
export type Exec = (
  cmd: string,
  args: readonly string[],
  options: { cwd: string; timeoutMs: number; env?: Record<string, string> },
) => Promise<ExecResult>;

export interface RunnerFs {
  exists: (path: string) => Promise<boolean>;
  readFile: (path: string) => Promise<string>;
  writeFile: (path: string, data: string) => Promise<void>;
}

export interface T1Input {
  clone: string;
  sha: string;
  changed: readonly ChangedSymbol[];
  head: GraphSnapshot;
  /** Directory for the throwaway worktree (outside the clone). */
  workRoot: string;
  timeouts?: Partial<typeof T1_TIMEOUTS>;
}

type Pm = 'pnpm' | 'yarn' | 'yarn1' | 'npm';

/** Package-manager commands; everything runs through corepack so the repository's pinned version is used. */
export const pmCommands = (pm: Pm, workspace = false) => {
  const run = (args: string[]): [string, string[]] =>
    pm === 'npm' ? ['npm', args] : ['corepack', [pm === 'yarn1' ? 'yarn' : pm, ...args]];
  const bin = (args: string[]): [string, string[]] =>
    pm === 'npm' ? ['npx', ['--no-install', ...args]] : run(['exec', ...args]);
  return {
    install: run(
      pm === 'pnpm'
        ? ['install', '--frozen-lockfile', '--ignore-scripts']
        : pm === 'yarn'
          ? ['install', '--immutable', '--mode=skip-build']
          : pm === 'yarn1'
            ? ['install', '--frozen-lockfile', '--ignore-scripts']
            : ['ci', '--ignore-scripts'],
    ),
    addStryker: run(
      pm === 'pnpm'
        ? ['add', '-D', ...(workspace ? ['-w'] : []), '--ignore-scripts', ...STRYKER_PACKAGES]
        : pm === 'yarn'
          ? ['add', '-D', '--mode=skip-build', ...STRYKER_PACKAGES]
          : pm === 'yarn1'
            ? ['add', '-D', ...(workspace ? ['-W'] : []), '--ignore-scripts', ...STRYKER_PACKAGES]
            : ['install', '-D', '--ignore-scripts', ...STRYKER_PACKAGES],
    ),
    vitest: (outputFile: string) =>
      bin(['vitest', 'run', '--reporter=json', `--outputFile=${outputFile}`]),
    stryker: (config: string) => bin(['stryker', 'run', config]),
  };
};

const NO_MUTANTS: MutantCounts = {
  total: 0,
  killed: 0,
  survived: 0,
  noCoverage: 0,
  timeout: 0,
  other: 0,
};
// eslint-disable-next-line no-control-regex -- terminal colour codes are what this strips
const ANSI = /\u001b\[[0-9;]*m/g;
/** A step's message with the throwaway checkout's path replaced, so reports hold no local paths. */
export function redact(message: string, paths: readonly string[]): string {
  return paths.reduce((m, p) => (p.length > 0 ? m.split(p).join('<worktree>') : m), message);
}
/** Warning-level lines (Stryker `WARN`, Yarn peer-dependency and similar notices) that can mention "error". */
const WARNING = /\bWARN(ING)?\b|\bYN00(02|60|86)\b/i;
/**
 * The error lines of a failed step (Stryker logs to stdout), else its last lines. Warning-level lines are
 * left out first, so a run of warnings cannot hide the line that says why the step failed.
 */
export function tail(stderr: string, stdout = ''): string {
  const lines = `${stderr}\n${stdout}`
    .split('\n')
    .map((l) => l.replace(ANSI, '').trim())
    .filter((l) => l.length > 0 && !WARNING.test(l));
  const errors = lines.filter((l) => /\berror\b/i.test(l));
  return (errors.length > 0 ? errors.slice(0, 3) : lines.slice(-3)).join(' | ').slice(0, 600);
}

export const MUTATION_REPORT = '.ahal-mutation.json';
export const SUITE_REPORT = '.ahal-vitest.json';
export const STRYKER_CONFIG = '.ahal-stryker.config.json';

export function strykerConfig(mutate: readonly string[]) {
  return {
    $schema: './node_modules/@stryker-mutator/core/schema/stryker-schema.json',
    testRunner: 'vitest',
    plugins: ['@stryker-mutator/vitest-runner'],
    coverageAnalysis: 'perTest',
    mutate,
    reporters: ['json'],
    jsonReporter: { fileName: MUTATION_REPORT },
    disableTypeChecks: true,
    concurrency: 4,
    timeoutMS: 60_000,
    // Forks, not threads: suites that pass Node flags (trpc's --expose-gc) cannot start worker threads.
    vitest: { pool: 'forks' },
    // Mutate the throwaway worktree itself: no sandbox copy of a monorepo (and its workspace symlinks).
    inPlace: true,
    tempDirName: '.stryker-tmp',
    cleanTempDir: true,
  };
}

export async function runT1(
  input: T1Input,
  exec: Exec,
  fs: RunnerFs,
  clock: () => number,
): Promise<T1Outcome> {
  const started = clock();
  const t = { ...T1_TIMEOUTS, ...input.timeouts };
  const outcome = (o: Partial<T1Outcome> & Pick<T1Outcome, 'status'>): T1Outcome => ({
    error: null,
    mutants: NO_MUTANTS,
    killingTests: [],
    structural: [],
    durations: null,
    ...o,
    wallMs: Math.round(clock() - started),
  });
  const { mutate, skipped } = mutateRanges(input.changed, input.head);
  if (mutate.length === 0)
    return outcome({
      status: 'no_mutants',
      error:
        skipped.length > 0
          ? `changed code only in paths Stryker reads as globs: ${skipped.join(', ')}`
          : 'no changed non-test function, method or class',
    });

  const wt = `${input.workRoot.replace(/\/$/, '')}/t1-${input.sha.slice(0, 12)}`;
  const git = (args: string[]) =>
    exec('git', ['-C', input.clone, ...args], { cwd: input.clone, timeoutMs: 120_000 });
  const add = await git(['worktree', 'add', '--detach', '--force', wt, input.sha]);
  if (add.code !== 0)
    return outcome({ status: 'failed', error: `worktree: ${redact(tail(add.stderr), [wt])}` });
  try {
    const found = await packageManager(wt, fs);
    if (!found)
      return outcome({
        status: 'failed',
        error: 'no lockfile (pnpm, yarn or npm) at the repository root',
      });
    const cmd = pmCommands(found.pm, found.workspace);
    const env = {
      COREPACK_ENABLE_DOWNLOAD_PROMPT: '0',
      CI: '1',
      YARN_ENABLE_IMMUTABLE_INSTALLS: 'false',
    };
    const step = async (name: string, [c, args]: [string, string[]], timeoutMs: number) => {
      const r = await exec(c, args, { cwd: wt, timeoutMs, env });
      if (r.timedOut) return `${name}: timed out after ${Math.round(timeoutMs / 60_000)} min`;
      return r.code === 0
        ? null
        : `${name}: exit ${r.code}: ${redact(tail(r.stderr, r.stdout), [wt, input.workRoot.replace(/\/$/, '')])}`;
    };
    const installError = await step('install', cmd.install, t.installMs);
    if (installError) return outcome({ status: 'failed', error: installError });
    // Stryker runs through its vitest runner: a suite on another runner (older Jest commits) gives no T1 labels.
    if (!(await fs.exists(`${wt}/node_modules/vitest/package.json`)))
      return outcome({
        status: 'failed',
        error: 'the test suite does not use vitest (T1 runs Stryker with its vitest runner only)',
      });
    const strykerInstall = await step('add stryker', cmd.addStryker, t.installMs);
    if (strykerInstall) return outcome({ status: 'failed', error: strykerInstall });

    // One plain run for per-file durations (failing tests are fine; a missing report means unknown durations).
    await exec(...cmd.vitest(`${wt}/${SUITE_REPORT}`), { cwd: wt, timeoutMs: t.suiteMs, env });
    const durations = (await fs.exists(`${wt}/${SUITE_REPORT}`))
      ? vitestDurations(await fs.readFile(`${wt}/${SUITE_REPORT}`), wt)
      : null;

    await fs.writeFile(
      `${wt}/${STRYKER_CONFIG}`,
      `${JSON.stringify(strykerConfig(mutate), null, 2)}\n`,
    );
    const strykerError = await step('stryker', cmd.stryker(STRYKER_CONFIG), t.strykerMs);
    if (!(await fs.exists(`${wt}/${MUTATION_REPORT}`)))
      return outcome({
        status: 'failed',
        error: strykerError ?? 'stryker wrote no report',
        durations,
      });
    const parsed = parseMutationReport(await fs.readFile(`${wt}/${MUTATION_REPORT}`), wt);
    if (parsed.mutants.total === 0)
      return outcome({ status: 'no_mutants', error: strykerError, durations });
    return outcome({
      status: 'ok',
      error: strykerError,
      mutants: parsed.mutants,
      killingTests: parsed.killingTests,
      structural: structuralLabels(input.head, parsed.killed),
      durations: durations && Object.keys(durations).length > 0 ? durations : null,
    });
  } finally {
    // A monorepo's node_modules can take minutes to delete; if git cannot remove the worktree, delete the
    // directory and prune the clone's worktree list so no stale entry or disk use is left behind.
    const removed = await exec('git', ['-C', input.clone, 'worktree', 'remove', '--force', wt], {
      cwd: input.clone,
      timeoutMs: 600_000,
    });
    if (removed.code !== 0) {
      await exec('rm', ['-rf', wt], { cwd: input.clone, timeoutMs: 600_000 });
      await git(['worktree', 'prune']);
    }
  }
}

/** The repository's package manager (by lockfile) and whether the root is a workspace root. */
async function packageManager(
  root: string,
  fs: RunnerFs,
): Promise<{ pm: Pm; workspace: boolean } | null> {
  const pkg = (await fs.exists(`${root}/package.json`))
    ? (JSON.parse(await fs.readFile(`${root}/package.json`)) as {
        packageManager?: string;
        workspaces?: unknown;
      })
    : {};
  const workspaces = pkg.workspaces !== undefined;
  if (await fs.exists(`${root}/pnpm-lock.yaml`))
    return { pm: 'pnpm', workspace: await fs.exists(`${root}/pnpm-workspace.yaml`) };
  if (await fs.exists(`${root}/yarn.lock`))
    return {
      pm: pkg.packageManager?.startsWith('yarn@1') || !pkg.packageManager ? 'yarn1' : 'yarn',
      workspace: workspaces,
    };
  if (await fs.exists(`${root}/package-lock.json`)) return { pm: 'npm', workspace: workspaces };
  return null;
}
