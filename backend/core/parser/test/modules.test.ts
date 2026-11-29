import { describe, expect, it } from 'vitest';

import { createModuleResolver } from '../src/index.js';

const resolver = createModuleResolver({
  files: [
    'src/a.ts',
    'src/util/index.ts',
    'src/esm.ts',
    'src/c.tsx',
    'src/types.d.ts',
    'packages/core/src/index.ts',
    'packages/core/src/sub/x.ts',
    'apps/web/lib/db.ts',
    'legacy/x.js',
  ],
  workspacePackages: [
    {
      name: '@acme/core',
      dir: 'packages/core',
      entries: ['packages/core/dist/index.d.ts', 'packages/core/src/index.ts'],
      subpaths: { './sub/*': 'packages/core/src/sub/*', './exact': 'packages/core/src/sub/x.ts' },
    },
    { name: '@acme/empty', dir: 'packages/empty', entries: ['packages/empty/dist/index.d.ts'] },
    { name: '@acme/noentry', dir: 'packages/core' },
  ],
  aliases: [
    { pattern: '@/*', targets: ['apps/web/*'] },
    { pattern: 'exact', targets: ['src/a.ts'] },
    { pattern: '~/*', targets: ['nowhere/*'] },
    { pattern: '*', targets: ['typings/*'] },
  ],
});

describe('createModuleResolver', () => {
  it('resolves relative specifiers with extension and index probing', () => {
    expect(resolver.resolve('./a', 'src/b.ts')).toEqual({ kind: 'internal', path: 'src/a.ts' });
    expect(resolver.resolve('./util', 'src/b.ts')).toEqual({
      kind: 'internal',
      path: 'src/util/index.ts',
    });
    expect(resolver.resolve('./esm.js', 'src/b.ts')).toEqual({
      kind: 'internal',
      path: 'src/esm.ts',
    });
    expect(resolver.resolve('../c', 'src/x/y.ts')).toEqual({ kind: 'internal', path: 'src/c.tsx' });
    expect(resolver.resolve('./types', 'src/b.ts')).toEqual({
      kind: 'internal',
      path: 'src/types.d.ts',
    });
    expect(resolver.resolve('../legacy/x.js', 'src/b.ts')).toEqual({
      kind: 'internal',
      path: 'legacy/x.js',
    });
    expect(resolver.resolve('./missing', 'src/b.ts')).toEqual({ kind: 'internal', path: null });
    expect(resolver.resolve('/src/a', 'x.ts')).toEqual({ kind: 'internal', path: 'src/a.ts' });
  });

  it('resolves tsconfig aliases and workspace packages', () => {
    expect(resolver.resolve('@/lib/db', 'apps/web/page.tsx')).toEqual({
      kind: 'internal',
      path: 'apps/web/lib/db.ts',
    });
    expect(resolver.resolve('exact', 'x.ts')).toEqual({ kind: 'internal', path: 'src/a.ts' });
    expect(resolver.resolve('~/gone', 'x.ts')).toEqual({ kind: 'internal', path: null });
    // A catch-all `*` alias falls through to package resolution when its target does not exist.
    expect(resolver.resolve('react', 'x.ts')).toEqual({ kind: 'external', packageName: 'react' });
    expect(resolver.resolve('@acme/core', 'x.ts')).toEqual({
      kind: 'internal',
      path: 'packages/core/src/index.ts',
    });
    expect(resolver.resolve('@acme/core/sub/x', 'x.ts')).toEqual({
      kind: 'internal',
      path: 'packages/core/src/sub/x.ts',
    });
    expect(resolver.resolve('@acme/empty', 'x.ts')).toEqual({ kind: 'internal', path: null });
  });

  it('applies scoped aliases only inside their tsconfig directory', () => {
    const scoped = createModuleResolver({
      files: ['apps/web/lib/a.ts', 'apps/api/lib/a.ts'],
      aliases: [
        { pattern: '~/*', targets: ['apps/web/*'], scope: 'apps/web' },
        { pattern: '~/*', targets: ['apps/api/*'], scope: 'apps/api' },
      ],
    });
    expect(scoped.resolve('~/lib/a', 'apps/web/page.ts')).toEqual({
      kind: 'internal',
      path: 'apps/web/lib/a.ts',
    });
    expect(scoped.resolve('~/lib/a', 'apps/api/route.ts')).toEqual({
      kind: 'internal',
      path: 'apps/api/lib/a.ts',
    });
    expect(scoped.resolve('~/lib/a', 'packages/x.ts')).toEqual({
      kind: 'external',
      packageName: '~',
    });
  });

  it('uses only declared workspace entry points and subpath exports', () => {
    expect(resolver.resolve('@acme/core/exact', 'x.ts')).toEqual({
      kind: 'internal',
      path: 'packages/core/src/sub/x.ts',
    });
    expect(resolver.resolve('@acme/core/sub/x', 'x.ts')).toEqual({
      kind: 'internal',
      path: 'packages/core/src/sub/x.ts',
    });
    expect(resolver.resolve('@acme/core/src/index', 'x.ts')).toEqual({
      kind: 'internal',
      path: 'packages/core/src/index.ts',
    });
    // Declared entry missing (unbuilt dist) or no entry: in-repo but unresolvable — never a guessed src/index.
    expect(resolver.resolve('@acme/empty', 'x.ts')).toEqual({ kind: 'internal', path: null });
    expect(resolver.resolve('@acme/noentry', 'x.ts')).toEqual({ kind: 'internal', path: null });
    const suffixed = createModuleResolver({
      files: ['a/b.ts'],
      aliases: [{ pattern: '#x/*.js', targets: ['a/*.ts'] }],
    });
    expect(suffixed.resolve('#x/b.js', 'q.ts')).toEqual({ kind: 'internal', path: 'a/b.ts' });
  });

  it('treats everything else as external packages', () => {
    expect(resolver.resolve('react', 'x.ts')).toEqual({ kind: 'external', packageName: 'react' });
    expect(resolver.resolve('@tanstack/query-core/build', 'x.ts')).toEqual({
      kind: 'external',
      packageName: '@tanstack/query-core',
    });
    expect(resolver.resolve('node:fs', 'x.ts')).toEqual({ kind: 'external', packageName: 'fs' });
  });
});
