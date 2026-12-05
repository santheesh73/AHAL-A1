// Repo layout discovery: workspace packages (with their declared entry points), tsconfig path aliases
// (following relative `extends`), TypeScript projects and the package manager. Reads only regular files
// inside the checkout.
import { posix } from 'node:path';

import { z } from 'zod';

import type { PathAlias, WorkspacePackage } from '@ahal/core-parser';

import { readInside } from './files.js';

const MAX_CONFIG_BYTES = 1_000_000;

const Condition: z.ZodType<unknown> = z.lazy(() =>
  z.union([z.string(), z.array(Condition), z.record(z.string(), Condition), z.null()]),
);
const PackageJson = z.looseObject({
  name: z.string().optional(),
  packageManager: z.string().optional(),
  source: z.string().optional(),
  types: z.string().optional(),
  typings: z.string().optional(),
  module: z.string().optional(),
  main: z.string().optional(),
  exports: Condition.optional(),
});
const Tsconfig = z.looseObject({
  extends: z.union([z.string(), z.array(z.string())]).optional(),
  compilerOptions: z
    .looseObject({
      baseUrl: z.string().optional(),
      paths: z.record(z.string(), z.array(z.string())).optional(),
      customConditions: z.array(z.string()).optional(),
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

/** A JSON / JSONC file inside `root` (size-capped); null when missing, too large or malformed. */
export async function readJson(root: string, path: string): Promise<unknown> {
  const read = await readInside(root, path, MAX_CONFIG_BYTES);
  if (read.kind !== 'text') return null;
  try {
    return JSON.parse(stripJsonc(read.text));
  } catch {
    return null;
  }
}

const dirOf = (path: string) => (posix.dirname(path) === '.' ? '' : posix.dirname(path));
const within = (dir: string, rel: string) =>
  posix.normalize(posix.join(dir, rel)).replace(/^\.\//, '');

const CONDITION_ORDER = [
  'source',
  'types',
  'typings',
  'import',
  'module',
  'default',
  'require',
  'node',
];

/**
 * Every file a conditional-exports value can point to, best first: the repository's own custom conditions
 * (tsconfig `customConditions`, typically pointing at source), then `source`/`types`/… by the usual preference.
 * Unknown conditions that the repository does not enable are never used (nothing guessed).
 */
export function pickExports(value: unknown, custom: readonly string[] = []): string[] {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap((v) => pickExports(v, custom));
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const keys = [...custom, ...CONDITION_ORDER].filter((k, i, all) => all.indexOf(k) === i);
    return keys.flatMap((key) => (key in record ? pickExports(record[key], custom) : []));
  }
  return [];
}

/** First file a conditional-exports value points to, by condition preference (`source`/`types` first). */
export const pickExport = (value: unknown, custom: readonly string[] = []): string | null =>
  pickExports(value, custom)[0] ?? null;

/** Union of `compilerOptions.customConditions` over every tsconfig in the checkout (sorted). */
export async function discoverCustomConditions(
  root: string,
  files: readonly string[],
): Promise<string[]> {
  const found = new Set<string>();
  for (const path of files.filter(
    (f) => /(^|\/)tsconfig[^/]*\.json$/.test(f) && !f.includes('node_modules/'),
  )) {
    const parsed = Tsconfig.safeParse(await readJson(root, path));
    for (const c of parsed.success ? (parsed.data.compilerOptions?.customConditions ?? []) : [])
      found.add(c);
  }
  return [...found].sort();
}

/** Workspace packages with the entry files their package.json declares (ordered by preference). */
export async function discoverWorkspacePackages(
  root: string,
  files: readonly string[],
  customConditions: readonly string[] = [],
): Promise<WorkspacePackage[]> {
  const out: WorkspacePackage[] = [];
  const present = new Set(files);
  const exists = (path: string) => [path, `${path}.ts`, `${path}.tsx`].some((p) => present.has(p));
  for (const path of files.filter(
    (f) => /(^|\/)package\.json$/.test(f) && !f.includes('node_modules/'),
  )) {
    const parsed = PackageJson.safeParse(await readJson(root, path));
    if (!parsed.success) continue;
    const pkg = parsed.data;
    const name = pkg.name;
    if (!name) continue;
    const dir = dirOf(path);
    const exportsField = pkg.exports;
    const isSubpathMap =
      exportsField !== null &&
      typeof exportsField === 'object' &&
      !Array.isArray(exportsField) &&
      Object.keys(exportsField).some((k) => k.startsWith('.'));
    const rootExport = isSubpathMap ? (exportsField as Record<string, unknown>)['.'] : exportsField;
    const entries = [
      pkg.source,
      ...pickExports(rootExport, customConditions),
      pkg.types,
      pkg.typings,
      pkg.module,
      pkg.main,
    ]
      .filter((e): e is string => typeof e === 'string' && e.length > 0)
      .map((e) => within(dir, e));
    const subpaths: Record<string, string> = {};
    if (isSubpathMap) {
      for (const [key, value] of Object.entries(exportsField as Record<string, unknown>)) {
        if (key === '.' || !key.startsWith('./')) continue;
        const candidates = pickExports(value, customConditions).map((t) => within(dir, t));
        const target = candidates.find(exists) ?? candidates[0];
        if (target) subpaths[key] = target;
      }
    }
    out.push({ name, dir, entries: [...new Set(entries)], subpaths });
  }
  return out.sort((a, b) =>
    a.name < b.name ? -1 : a.name > b.name ? 1 : a.dir < b.dir ? -1 : a.dir > b.dir ? 1 : 0,
  );
}

interface ResolvedTsconfig {
  baseUrl: string | null; // repo-relative
  paths: Record<string, string[]> | null;
  pathsDir: string;
}

async function loadTsconfig(
  root: string,
  path: string,
  depth = 0,
  seen = new Set<string>(),
): Promise<ResolvedTsconfig | null> {
  if (depth > 6 || seen.has(path)) return null;
  seen.add(path);
  const parsed = Tsconfig.safeParse(await readJson(root, path));
  if (!parsed.success) return null;
  const dir = dirOf(path);
  // Inherit from relative `extends` (package extends live in node_modules and are not followed).
  let base: ResolvedTsconfig = { baseUrl: null, paths: null, pathsDir: dir };
  const parents =
    typeof parsed.data.extends === 'string' ? [parsed.data.extends] : (parsed.data.extends ?? []);
  for (const ext of parents) {
    if (!ext.startsWith('.')) continue;
    const target = within(dir, ext.endsWith('.json') ? ext : `${ext}.json`);
    const inherited = await loadTsconfig(root, target, depth + 1, seen);
    if (inherited)
      base = {
        ...base,
        ...(inherited.baseUrl !== null ? { baseUrl: inherited.baseUrl } : {}),
        ...(inherited.paths ? { paths: inherited.paths, pathsDir: inherited.pathsDir } : {}),
      };
  }
  const options = parsed.data.compilerOptions;
  return {
    baseUrl: options?.baseUrl !== undefined ? within(dir, options.baseUrl) : base.baseUrl,
    paths: options?.paths ?? base.paths,
    pathsDir: options?.paths ? dir : base.pathsDir,
  };
}

/** `paths` from every tsconfig*.json (with inherited ones), scoped to the tsconfig's directory, targets repo-relative. */
export async function discoverPathAliases(
  root: string,
  files: readonly string[],
): Promise<PathAlias[]> {
  const out: PathAlias[] = [];
  for (const path of files.filter(
    (f) => /(^|\/)tsconfig[^/]*\.json$/.test(f) && !f.includes('node_modules/'),
  )) {
    const config = await loadTsconfig(root, path);
    if (!config?.paths) continue;
    const dir = dirOf(path);
    const base = config.baseUrl ?? config.pathsDir;
    for (const [pattern, targets] of Object.entries(config.paths)) {
      out.push({
        pattern,
        targets: targets.map((t) => within(base, t)),
        ...(dir ? { scope: dir } : {}),
      });
    }
  }
  return out;
}

/** TypeScript projects to index: workspace-package directories with a tsconfig.json, plus the root's. */
export function discoverTsProjects(files: readonly string[]): string[] {
  const tsconfigDirs = new Set(
    files.filter((f) => /(^|\/)tsconfig\.json$/.test(f) && !f.includes('node_modules/')).map(dirOf),
  );
  const packageDirs = new Set(
    files.filter((f) => /(^|\/)package\.json$/.test(f) && !f.includes('node_modules/')).map(dirOf),
  );
  const projects = [...tsconfigDirs]
    .filter((d) => d === '' || packageDirs.has(d))
    .map((d) => (d === '' ? '.' : d));
  return projects.sort();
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
