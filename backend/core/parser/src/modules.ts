// Module specifier resolution against an in-memory file list (pure; the adapter supplies the file list,
// workspace packages and tsconfig path aliases).
import { posix } from 'node:path';

export interface WorkspacePackage {
  name: string;
  /** Repo-relative directory, e.g. `packages/server` ('' for the repo root). */
  dir: string;
  /** Repo-relative entry files from package.json, in preference order (`source`, `exports['.']`, `types`, `module`, `main`). */
  entries?: readonly string[];
  /** Repo-relative targets of package.json `exports` subpaths, e.g. `{ './client': 'packages/x/src/client.ts' }`. */
  subpaths?: Readonly<Record<string, string>>;
}

export interface PathAlias {
  /** tsconfig `paths` key, e.g. `@/*` or `~/lib/*`. */
  pattern: string;
  /** Repo-relative targets, e.g. `apps/web/src/*`. */
  targets: string[];
  /** Directory of the tsconfig that declares the alias: it applies only to files under it ('' = repo-wide). */
  scope?: string;
}

export type ModuleResolution =
  { kind: 'internal'; path: string | null } | { kind: 'external'; packageName: string };

export interface ModuleResolver {
  resolve(specifier: string, fromPath: string): ModuleResolution;
}

const EXTENSIONS = ['.ts', '.tsx', '.d.ts', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'];

const packageNameOf = (spec: string) => {
  const parts = spec.split('/');
  return spec.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0]!;
};

export function createModuleResolver(input: {
  files: Iterable<string>;
  workspacePackages?: readonly WorkspacePackage[];
  aliases?: readonly PathAlias[];
}): ModuleResolver {
  const files = new Set(input.files);
  const packages = [...(input.workspacePackages ?? [])].sort(
    (a, b) => b.name.length - a.name.length,
  );
  // Most specific first: deeper scopes, then longer patterns.
  const aliases = [...(input.aliases ?? [])].sort(
    (a, b) =>
      (b.scope ?? '').length - (a.scope ?? '').length || b.pattern.length - a.pattern.length,
  );

  const probe = (base: string): string | null => {
    const normal = posix.normalize(base).replace(/^\.\//, '');
    if (files.has(normal) && !/\.(js|jsx|mjs|cjs)$/.test(normal)) return normal;
    // ESM TypeScript imports `./x.js` for `./x.ts`.
    const stripped = normal.replace(/\.(js|jsx|mjs|cjs)$/, '');
    for (const ext of EXTENSIONS) if (files.has(stripped + ext)) return stripped + ext;
    if (files.has(normal)) return normal;
    for (const ext of EXTENSIONS)
      if (files.has(`${normal}/index${ext}`)) return `${normal}/index${ext}`;
    return null;
  };

  return {
    resolve(specifier, fromPath) {
      if (
        specifier.startsWith('./') ||
        specifier.startsWith('../') ||
        specifier === '.' ||
        specifier === '..'
      ) {
        return { kind: 'internal', path: probe(posix.join(posix.dirname(fromPath), specifier)) };
      }
      if (specifier.startsWith('/')) return { kind: 'internal', path: probe(specifier.slice(1)) };
      // tsconfig `paths`: like TypeScript, fall through to package resolution when no target exists. A
      // specific alias (`~/*`, `@/lib/*`) that matched but found nothing is an unresolvable in-repo import;
      // only a catch-all `*` alias falls through to packages.
      let specificAliasMatched = false;
      for (const alias of aliases) {
        if (alias.scope && !fromPath.startsWith(`${alias.scope}/`)) continue;
        const star = alias.pattern.indexOf('*');
        const prefix = star >= 0 ? alias.pattern.slice(0, star) : alias.pattern;
        const suffix = star >= 0 ? alias.pattern.slice(star + 1) : '';
        const matches =
          star >= 0
            ? specifier.startsWith(prefix) &&
              specifier.endsWith(suffix) &&
              specifier.length >= prefix.length + suffix.length
            : specifier === alias.pattern;
        if (!matches) continue;
        const rest =
          star >= 0 ? specifier.slice(prefix.length, specifier.length - suffix.length) : '';
        for (const target of alias.targets) {
          const found = probe(target.replace('*', rest));
          if (found) return { kind: 'internal', path: found };
        }
        if (prefix !== '' || suffix !== '') specificAliasMatched = true;
      }
      const name = packageNameOf(specifier);
      const pkg = packages.find((p) => p.name === name);
      if (pkg) {
        // Only what the package declares: no guessed entry points.
        const sub = specifier.slice(name.length);
        if (sub === '') {
          for (const entry of pkg.entries ?? []) {
            const found = probe(entry);
            if (found) return { kind: 'internal', path: found };
          }
          return { kind: 'internal', path: null };
        }
        const key = `.${sub}`;
        const exact = pkg.subpaths?.[key];
        if (exact) return { kind: 'internal', path: probe(exact) };
        for (const [pattern, target] of Object.entries(pkg.subpaths ?? {})) {
          const star = pattern.indexOf('*');
          if (star < 0 || !key.startsWith(pattern.slice(0, star))) continue;
          const found = probe(target.replace('*', key.slice(star)));
          if (found) return { kind: 'internal', path: found };
        }
        return { kind: 'internal', path: probe(`${pkg.dir ? `${pkg.dir}/` : ''}${sub.slice(1)}`) };
      }
      if (specificAliasMatched) return { kind: 'internal', path: null };
      return { kind: 'external', packageName: name.replace(/^node:/, '') };
    },
  };
}
