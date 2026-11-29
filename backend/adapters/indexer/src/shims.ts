// Package-manager shims. A repo that vendors its Yarn release (`yarnPath` in .yarnrc.yml) must run that
// exact file; Corepack's `yarn` shim would otherwise download the version named in packageManager.
// NOTE: this executes the repository's vendored Yarn — used only for dependency installs, which run repo
// tooling by nature (ADR 0002-resolver, "dependency installs"). Indexing itself never needs it.
import { chmod, lstat, mkdir, readFile, writeFile } from 'node:fs/promises';
import { delimiter, join, normalize } from 'node:path';

/** `yarnPath` from .yarnrc.yml when it is a plain relative path inside the repo; null otherwise. */
export function parseYarnPath(yarnrc: string): string | null {
  const m = /^yarnPath:\s*["']?([^"'\n]+?)["']?\s*$/m.exec(yarnrc);
  if (!m) return null;
  const path = normalize(m[1]!);
  if (!/^[A-Za-z0-9._/@+-]+$/.test(path) || path.startsWith('/') || path.startsWith('..'))
    return null;
  return path;
}

/** Single-quotes a string for POSIX sh. */
export const shellQuote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/**
 * Writes shims into `binDir` and returns env overrides (PATH first) for child processes in `root`.
 * Without a vendored package manager only Corepack's prompt is disabled.
 */
export async function packageManagerEnv(
  root: string,
  binDir: string,
): Promise<Record<string, string>> {
  const env: Record<string, string> = { COREPACK_ENABLE_DOWNLOAD_PROMPT: '0' };
  const yarnrc = await readFile(join(root, '.yarnrc.yml'), 'utf8').catch(() => null);
  const yarnPath = yarnrc ? parseYarnPath(yarnrc) : null;
  if (!yarnPath) return env;
  const target = join(root, yarnPath);
  const info = await lstat(target).catch(() => null);
  if (!info?.isFile()) return env;
  await mkdir(binDir, { recursive: true });
  const shim = join(binDir, 'yarn');
  await writeFile(
    shim,
    `#!/bin/sh\nexec ${shellQuote(process.execPath)} ${shellQuote(target)} "$@"\n`,
  );
  await chmod(shim, 0o755);
  return {
    ...env,
    PATH: `${binDir}${delimiter}${process.env.PATH ?? ''}`,
    COREPACK_ENABLE_STRICT: '0',
  };
}
