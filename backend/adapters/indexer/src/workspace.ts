// Repo layout discovery: workspace packages, tsconfig path aliases, package manager.
import { readFile } from 'node:fs/promises';
import { dirname, join, posix } from 'node:path';

import { z } from 'zod';

import type { PathAlias, WorkspacePackage } from '@ahal/core-parser';

const PackageJson = z.looseObject({
  name: z.string().optional(),
  packageManager: z.string().optional(),
});
const Tsconfig = z.looseObject({
  compilerOptions: z
    .looseObject({
      baseUrl: z.string().optional(),
      paths: z.record(z.string(), z.array(z.string())).optional(),
    })
    .optional(),
});

/** Strips // and /* *\/ comments and trailing commas (tsconfig is JSONC), outside of strings. */
export function stripJsonc(text: string): string {
  let out = '';
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    const next = text[i + 1];
    if (inString) {
      out += c;
      if (c === '\\') {
        out += next ?? '';
        i += 1;
      } else if (c === '"') inString = false;
    } else if (c === '"') {
      inString = true;
      out += c;
    } else if (c === '/' && next === '/') {
      while (i < text.length && text[i] !== '\n') i += 1;
      out += '\n';
    } else if (c === '/' && next === '*') {
      i += 2;
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i += 1;
      i += 1;
    } else out += c;
  }
  return out.replace(/,(\s*[}\]])/g, '$1');
}

const readJson = async (root: string, path: string): Promise<unknown> => {
  try {
    return JSON.parse(stripJsonc(await readFile(join(root, path), 'utf8')));
  } catch {
    return null;
  }
};

export async function discoverWorkspacePackages(
  root: string,
  files: readonly string[],
): Promise<WorkspacePackage[]> {
  const out: WorkspacePackage[] = [];
  for (const path of files.filter(
    (f) => /(^|\/)package\.json$/.test(f) && !f.includes('node_modules/'),
  )) {
    const parsed = PackageJson.safeParse(await readJson(root, path));
    if (parsed.success && parsed.data.name)
      out.push({ name: parsed.data.name, dir: dirname(path) === '.' ? '' : dirname(path) });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name) || a.dir.localeCompare(b.dir));
}

/** `paths` from every tsconfig*.json, scoped to the tsconfig's directory, targets made repo-relative. */
export async function discoverPathAliases(
  root: string,
  files: readonly string[],
): Promise<PathAlias[]> {
  const out: PathAlias[] = [];
  for (const path of files.filter(
    (f) => /(^|\/)tsconfig[^/]*\.json$/.test(f) && !f.includes('node_modules/'),
  )) {
    const parsed = Tsconfig.safeParse(await readJson(root, path));
    const paths = parsed.success ? parsed.data.compilerOptions?.paths : undefined;
    if (!paths) continue;
    const dir = dirname(path) === '.' ? '' : dirname(path);
    const baseUrl = posix.join(
      dir,
      parsed.success ? (parsed.data.compilerOptions?.baseUrl ?? '.') : '.',
    );
    for (const [pattern, targets] of Object.entries(paths)) {
      out.push({
        pattern,
        targets: targets.map((t) => posix.normalize(posix.join(baseUrl, t)).replace(/^\.\//, '')),
        ...(dir ? { scope: dir } : {}),
      });
    }
  }
  return out;
}

export type PackageManager = 'pnpm' | 'yarn' | 'npm';

export async function detectPackageManager(
  root: string,
  files: readonly string[],
): Promise<PackageManager> {
  if (files.includes('pnpm-lock.yaml')) return 'pnpm';
  if (files.includes('yarn.lock')) return 'yarn';
  const pkg = PackageJson.safeParse(await readJson(root, 'package.json'));
  const pm = pkg.success ? pkg.data.packageManager : undefined;
  if (pm?.startsWith('pnpm')) return 'pnpm';
  if (pm?.startsWith('yarn')) return 'yarn';
  return 'npm';
}
