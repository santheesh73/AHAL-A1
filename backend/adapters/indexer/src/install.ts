// Dependency installs. Lifecycle scripts are disabled, but an install still runs the package manager the
// repository chooses (Corepack download or a vendored Yarn) and, for Yarn Berry, its configured plugins:
// it executes repository-controlled tooling. Whether AHAL may do this in production is a product decision
// (ADR 0002-resolver); the B1 spike measures both with and without.
import { execa } from 'execa';

import { childEnv } from './env.js';
import type { PackageManager } from './workspace.js';

export interface InstallResult {
  ok: boolean;
  durationMs: number;
  note: string | null;
}

export const installCommand = (pm: PackageManager): [string, string[]] => {
  switch (pm) {
    case 'pnpm':
      return [
        'pnpm',
        [
          'install',
          '--frozen-lockfile',
          '--ignore-scripts',
          '--ignore-pnpmfile',
          '--reporter=silent',
        ],
      ];
    case 'yarn':
      return ['yarn', ['install', '--immutable', '--mode=skip-build']];
    case 'npm':
      return ['npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund']];
    default: {
      const never: never = pm;
      throw new Error(`unknown package manager ${String(never)}`);
    }
  }
};

export async function installDependencies(
  cwd: string,
  pm: PackageManager,
  options: { timeoutMs?: number; env?: Record<string, string> } = {},
): Promise<InstallResult> {
  const [cmd, args] = installCommand(pm);
  const started = performance.now();
  const result = await execa(cmd, args, {
    cwd,
    timeout: options.timeoutMs ?? 45 * 60_000,
    reject: false,
    all: true,
    extendEnv: false,
    env: childEnv({
      COREPACK_ENABLE_DOWNLOAD_PROMPT: '0',
      YARN_ENABLE_SCRIPTS: '0',
      YARN_ENABLE_TELEMETRY: '0',
      npm_config_ignore_scripts: 'true',
      CI: '1',
      HUSKY: '0',
      ...options.env,
    }),
  });
  const durationMs = performance.now() - started;
  return {
    ok: result.exitCode === 0,
    durationMs,
    note:
      result.exitCode === 0
        ? null
        : (result.all ?? '').split('\n').filter(Boolean).slice(-3).join(' / ').slice(0, 300),
  };
}
