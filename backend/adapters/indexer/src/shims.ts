// Package-manager shims. A repo that vendors its Yarn release (`yarnPath` in .yarnrc.yml) must run that
// exact file; Corepack's `yarn` shim would otherwise try to download the version named in packageManager.
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { delimiter, join } from 'node:path';

/** `yarnPath` from .yarnrc.yml, or null. */
export function parseYarnPath(yarnrc: string): string | null {
  const m = /^yarnPath:\s*["']?([^"'\n]+?)["']?\s*$/m.exec(yarnrc);
  return m ? m[1]! : null;
}

/**
 * Writes shims into `binDir` and returns env overrides (PATH first) for child processes in `root`.
 * Without a vendored package manager the env is returned unchanged apart from Corepack prompts.
 */
export async function packageManagerEnv(
  root: string,
  binDir: string,
): Promise<Record<string, string>> {
  const env: Record<string, string> = { COREPACK_ENABLE_DOWNLOAD_PROMPT: '0' };
  const yarnrc = await readFile(join(root, '.yarnrc.yml'), 'utf8').catch(() => null);
  const yarnPath = yarnrc ? parseYarnPath(yarnrc) : null;
  if (!yarnPath) return env;
  await mkdir(binDir, { recursive: true });
  const shim = join(binDir, 'yarn');
  await writeFile(shim, `#!/bin/sh\nexec "${process.execPath}" "${join(root, yarnPath)}" "$@"\n`);
  await chmod(shim, 0o755);
  return {
    ...env,
    PATH: `${binDir}${delimiter}${process.env.PATH ?? ''}`,
    COREPACK_ENABLE_STRICT: '0',
  };
}
