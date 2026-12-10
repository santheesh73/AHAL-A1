import { existsSync } from 'node:fs';
import { mkdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  childEnv,
  createJobDir,
  detectPackageManager,
  discoverPathAliases,
  discoverTsProjects,
  discoverWorkspacePackages,
  installCommand,
  matchDurations,
  isSourcePath,
  packageManagerEnv,
  parseVmHwm,
  parseYarnPath,
  pickExport,
  pickExports,
  discoverCustomConditions,
  prNumberFromSubject,
  readSourceFiles,
  sharedParser,
  shellQuote,
  skippedFilesWarning,
  stripJsonc,
  withJobDir,
} from '../src/index.js';

describe('pure helpers', () => {
  it('reports files left out of the graph as a parse_timeout warning (none when nothing was skipped)', () => {
    expect(skippedFilesWarning({ tooLarge: 0, overBudget: 0 })).toEqual([]);
    expect(skippedFilesWarning({ tooLarge: 1, overBudget: 2 })).toEqual([
      {
        code: 'parse_timeout',
        message:
          '3 source file(s) were not analysed (1 over the per-file size limit, 2 past the analysis size budget): their calls are not in the graph',
      },
    ]);
  });

  it('reads PR numbers from squash and merge subjects', () => {
    expect(prNumberFromSubject('fix(server): handle abort (#6123)')).toBe(6123);
    expect(prNumberFromSubject('Merge pull request #42 from x/y')).toBe(42);
    expect(prNumberFromSubject('chore: release v11')).toBeNull();
  });

  it('parses VmHWM', () => {
    expect(parseVmHwm('Name:\tnode\nVmHWM:\t  2097152 kB\nVmRSS: 1 kB')).toBe(2048);
    expect(parseVmHwm('nothing')).toBeNull();
  });

  it('strips JSONC comments and trailing commas but not string contents', () => {
    const text = '{\n // c\n "a": "http://x/*y*/", /* block */ "b": [1, 2,],\n}';
    expect(JSON.parse(stripJsonc(text))).toEqual({ a: 'http://x/*y*/', b: [1, 2] });
    expect(JSON.parse(stripJsonc('{"q": "say \\"hi\\" // not a comment"}'))).toEqual({
      q: 'say "hi" // not a comment',
    });
  });

  it('selects source paths', () => {
    expect(isSourcePath('src/a.ts')).toBe(true);
    expect(isSourcePath('src/a.d.ts')).toBe(true);
    expect(isSourcePath('app/page.tsx')).toBe(true);
    expect(isSourcePath('node_modules/x/a.ts')).toBe(false);
    expect(isSourcePath('packages/x/dist/a.js')).toBe(false);
    expect(isSourcePath('public/app.min.js')).toBe(false);
    expect(isSourcePath('README.md')).toBe(false);
  });

  it('never runs lifecycle scripts or pnpmfiles when installing', () => {
    expect(installCommand('pnpm')[1]).toEqual(
      expect.arrayContaining(['--ignore-scripts', '--ignore-pnpmfile']),
    );
    expect(installCommand('yarn')[1]).toContain('--mode=skip-build');
    expect(installCommand('npm')[1]).toContain('--ignore-scripts');
  });

  it('passes only allowlisted environment variables to child processes', () => {
    process.env.AHAL_TEST_SECRET = 'do-not-leak';
    const env = childEnv({ EXTRA: '1' });
    expect(env.AHAL_TEST_SECRET).toBeUndefined();
    expect(env.EXTRA).toBe('1');
    expect(env.PATH).toBe(process.env.PATH);
    delete process.env.AHAL_TEST_SECRET;
  });

  it('accepts only plain relative yarnPath values and quotes shell arguments', () => {
    expect(
      parseYarnPath('nodeLinker: node-modules\nyarnPath: .yarn/releases/yarn-4.12.0.cjs\n'),
    ).toBe('.yarn/releases/yarn-4.12.0.cjs');
    expect(parseYarnPath("yarnPath: '.yarn/r.cjs'")).toBe('.yarn/r.cjs');
    expect(parseYarnPath('nodeLinker: pnp')).toBeNull();
    expect(parseYarnPath('yarnPath: .yarn/$(touch /tmp/pwned).cjs')).toBeNull();
    expect(parseYarnPath('yarnPath: `id`.cjs')).toBeNull();
    expect(parseYarnPath('yarnPath: ../../etc/yarn.cjs')).toBeNull();
    expect(parseYarnPath('yarnPath: /usr/bin/yarn.cjs')).toBeNull();
    expect(shellQuote("a'b $(c)")).toBe(`'a'\\''b $(c)'`);
  });

  it('picks the preferred file from conditional exports', () => {
    expect(pickExport('./dist/index.js')).toBe('./dist/index.js');
    expect(
      pickExport({
        import: { types: './dist/index.d.mts', default: './dist/index.mjs' },
        require: './dist/index.cjs',
      }),
    ).toBe('./dist/index.d.mts');
    expect(pickExport([{ node: './n.js' }, './fallback.js'])).toBe('./n.js');
    expect(pickExport({ browser: './b.js' })).toBeNull();
    expect(pickExport(null)).toBeNull();
  });

  it("prefers the repository's own custom conditions and lists every candidate", () => {
    const value = {
      '@acme/source': './src/index.ts',
      types: './dist/index.d.ts',
      default: './dist/index.mjs',
    };
    expect(pickExport(value)).toBe('./dist/index.d.ts'); // an unknown condition is never guessed
    expect(pickExport(value, ['@acme/source'])).toBe('./src/index.ts');
    expect(pickExports(value, ['@acme/source'])).toEqual([
      './src/index.ts',
      './dist/index.d.ts',
      './dist/index.mjs',
    ]);
    expect(pickExports(value, ['@acme/source', 'types'])).toEqual([
      './src/index.ts',
      './dist/index.d.ts',
      './dist/index.mjs',
    ]);
    expect(pickExports(undefined)).toEqual([]);
  });

  it('collects customConditions from every tsconfig and prefers sources that exist', async () => {
    await withJobDir(async (root) => {
      await mkdir(join(root, 'packages/ui'), { recursive: true });
      await writeFile(
        join(root, 'tsconfig.json'),
        '{ "compilerOptions": { "customConditions": ["@acme/source"] } }',
      );
      await writeFile(
        join(root, 'packages/ui/tsconfig.json'),
        '{ "compilerOptions": { "customConditions": ["@acme/dev", "@acme/source"] } }',
      );
      await writeFile(
        join(root, 'packages/ui/package.json'),
        JSON.stringify({
          name: '@acme/ui',
          types: 'dist/index.d.ts',
          exports: {
            '.': { '@acme/source': './src/index.ts', types: './dist/index.d.ts' },
            './internal': { '@acme/source': './src/internal.ts', types: './dist/internal.d.ts' },
            './legacy': { types: './dist/legacy.d.ts', default: './dist/legacy.js' },
          },
        }),
      );
      const files = [
        'tsconfig.json',
        'packages/ui/tsconfig.json',
        'packages/ui/package.json',
        'packages/ui/src/index.ts',
        'packages/ui/src/internal.ts',
      ];
      const conditions = await discoverCustomConditions(root, files);
      expect(conditions).toEqual(['@acme/dev', '@acme/source']);
      const [ui] = await discoverWorkspacePackages(root, files, conditions);
      expect(ui?.entries?.[0]).toBe('packages/ui/src/index.ts');
      expect(ui?.subpaths).toEqual({
        './internal': 'packages/ui/src/internal.ts',
        './legacy': 'packages/ui/dist/legacy.d.ts',
      });
      expect((await discoverWorkspacePackages(root, files))[0]?.entries?.[0]).toBe(
        'packages/ui/dist/index.d.ts',
      );
    });
  });

  it('discovers TS projects: workspace packages with a tsconfig, plus the root', () => {
    expect(
      discoverTsProjects([
        'tsconfig.json',
        'package.json',
        'packages/a/tsconfig.json',
        'packages/a/package.json',
        'examples/x/tsconfig.json',
        'node_modules/y/tsconfig.json',
        'node_modules/y/package.json',
      ]),
    ).toEqual(['.', 'packages/a']);
  });
});

describe('file-system helpers', () => {
  it('cleans up job directories, even on failure', async () => {
    const dir = await createJobDir();
    expect(existsSync(dir.path)).toBe(true);
    await dir.cleanup();
    await dir.cleanup();
    expect(existsSync(dir.path)).toBe(false);
    let seen = '';
    await expect(
      withJobDir((d) => {
        seen = d;
        return Promise.reject(new Error('boom'));
      }),
    ).rejects.toThrow('boom');
    expect(existsSync(seen)).toBe(false);
  });

  it('discovers workspace packages with declared entries, aliases through extends, and the package manager', async () => {
    await withJobDir(async (root) => {
      await mkdir(join(root, 'packages/core'), { recursive: true });
      await mkdir(join(root, 'apps/web'), { recursive: true });
      await writeFile(
        join(root, 'package.json'),
        '{ "name": "root", "packageManager": "yarn@4.0.0" }',
      );
      await writeFile(
        join(root, 'packages/core/package.json'),
        JSON.stringify({
          name: '@acme/core',
          main: './dist/index.js',
          exports: {
            '.': { types: './src/index.ts' },
            './client': './src/client.ts',
            './package.json': './package.json',
          },
        }),
      );
      await writeFile(join(root, 'apps/web/package.json'), '{ "private": true }');
      await writeFile(
        join(root, 'tsconfig.base.json'),
        '{ "compilerOptions": { "baseUrl": ".", "paths": { "@lib/*": ["packages/lib/*"] } } }',
      );
      await writeFile(
        join(root, 'apps/web/tsconfig.json'),
        '{ // web\n "extends": "../../tsconfig.base", "compilerOptions": { "strict": true, }, }',
      );
      await writeFile(
        join(root, 'apps/web/tsconfig.app.json'),
        '{ "compilerOptions": { "paths": { "~/*": ["./src/*"] } } }',
      );
      await writeFile(join(root, 'tsconfig.json'), '{ "extends": "@acme/tsconfig/base.json" }');
      const files = [
        'package.json',
        'packages/core/package.json',
        'apps/web/package.json',
        'tsconfig.base.json',
        'apps/web/tsconfig.json',
        'apps/web/tsconfig.app.json',
        'tsconfig.json',
        'node_modules/x/package.json',
      ];
      expect(await discoverWorkspacePackages(root, files)).toEqual([
        {
          name: '@acme/core',
          dir: 'packages/core',
          entries: ['packages/core/src/index.ts', 'packages/core/dist/index.js'],
          subpaths: {
            './client': 'packages/core/src/client.ts',
            './package.json': 'packages/core/package.json',
          },
        },
        { name: 'root', dir: '', entries: [], subpaths: {} },
      ]);
      expect(await discoverPathAliases(root, files)).toEqual([
        { pattern: '@lib/*', targets: ['packages/lib/*'] },
        { pattern: '@lib/*', targets: ['packages/lib/*'], scope: 'apps/web' },
        { pattern: '~/*', targets: ['apps/web/src/*'], scope: 'apps/web' },
      ]);
      expect(await detectPackageManager(root, files)).toBe('yarn');
      expect(await detectPackageManager(root, ['pnpm-lock.yaml'])).toBe('pnpm');
      expect(await detectPackageManager(join(root, 'missing'), [])).toBe('npm');
    });
  });

  it('reads source files with a size budget and never follows symlinks', async () => {
    await withJobDir(async (root) => {
      const outside = await createJobDir();
      try {
        await writeFile(join(outside.path, 'secret.ts'), 'const secret = 1;');
        await mkdir(join(root, 'src'));
        await writeFile(join(root, 'src/a.ts'), 'export const a = 1;');
        await writeFile(join(root, 'src/big.ts'), 'x'.repeat(50));
        await symlink(join(outside.path, 'secret.ts'), join(root, 'src/link.ts'));
        await symlink(outside.path, join(root, 'escape'));
        const r = await readSourceFiles(
          root,
          ['src/a.ts', 'src/big.ts', 'src/link.ts', 'escape/secret.ts', 'missing.ts'],
          { maxBytes: 40 },
        );
        expect(r.files).toEqual([{ path: 'src/a.ts', text: 'export const a = 1;' }]);
        expect(r.tooLarge).toEqual(['src/big.ts']);
        expect(r.rejected).toEqual(['src/link.ts', 'escape/secret.ts', 'missing.ts']);
        expect(r.overBudget).toEqual([]);
        expect(r.bytes).toBe(19);
      } finally {
        await outside.cleanup();
      }
    });
  });

  it('stops reading at the analysis byte budget, in the given order (B9)', async () => {
    await withJobDir(async (root) => {
      for (const [name, size] of [
        ['a.ts', 10],
        ['b.ts', 10],
        ['c.ts', 1],
        ['d.ts', 1],
      ] as const)
        await writeFile(join(root, name), 'x'.repeat(size));
      const r = await readSourceFiles(root, ['a.ts', 'b.ts', 'c.ts', 'd.ts'], { totalBytes: 15 });
      // b.ts would pass the budget: it and everything after it are left out, even the small ones.
      expect(r.files.map((f) => f.path)).toEqual(['a.ts']);
      expect(r.overBudget).toEqual(['b.ts', 'c.ts', 'd.ts']);
      expect(r.bytes).toBe(10);
      const exact = await readSourceFiles(root, ['a.ts', 'b.ts'], { totalBytes: 20 });
      expect(exact.overBudget).toEqual([]);
    });
  });

  it('shims a vendored Yarn release onto PATH with a quoted, validated path', async () => {
    await withJobDir(async (root) => {
      expect(await packageManagerEnv(root, join(root, 'bin'))).toEqual({
        COREPACK_ENABLE_DOWNLOAD_PROMPT: '0',
      });
      await writeFile(join(root, '.yarnrc.yml'), 'yarnPath: .yarn/releases/yarn.cjs\n');
      expect(await packageManagerEnv(root, join(root, 'bin'))).toEqual({
        COREPACK_ENABLE_DOWNLOAD_PROMPT: '0',
      }); // file missing
      await mkdir(join(root, '.yarn/releases'), { recursive: true });
      await writeFile(join(root, '.yarn/releases/yarn.cjs'), '');
      const env = await packageManagerEnv(root, join(root, 'bin'));
      expect(env.PATH?.startsWith(join(root, 'bin'))).toBe(true);
      expect(await readFile(join(root, 'bin/yarn'), 'utf8')).toContain(
        shellQuote(join(root, '.yarn/releases/yarn.cjs')),
      );
    });
  });
});

describe('matchDurations (B8)', () => {
  it('matches exact paths, else one unambiguous suffix at a path boundary', () => {
    const stored = new Map([
      ['src/a.test.ts', 1_000],
      ['b.test.ts', 2_000],
      ['src/x.test.ts', 3_000],
      ['c.test.ts', 4_000],
    ]);
    const files = [
      'src/a.test.ts', // exact
      'packages/p/b.test.ts', // unique suffix
      'packages/one/src/x.test.ts', // two test files fit src/x.test.ts: ambiguous
      'packages/two/src/x.test.ts',
      'lib/notc.test.ts', // not at a '/' boundary
      'pkg/src/a.test.ts', // src/a.test.ts is another file's exact path: not borrowed
    ];
    expect(matchDurations(stored, files)).toEqual({
      'src/a.test.ts': 1_000,
      'packages/p/b.test.ts': 2_000,
    });
  });
});

describe('sharedParser (B9 load-test fix)', () => {
  it('is created once per process and survives many parses without leaking grammar loads', async () => {
    const [a, b] = await Promise.all([sharedParser(), sharedParser()]);
    expect(a).toBe(b);
    expect(await sharedParser()).toBe(a);
    // Before the fix every analysis loaded both grammars again (~3.4 MiB each); 2,000 parses on the shared parser
    // must not grow the heap by anything close to that.
    const before = process.memoryUsage().rss;
    for (let i = 0; i < 2_000; i++) a.parse(`f${i}.ts`, `export const x${i} = ${i};`)?.delete();
    const grownMiB = (process.memoryUsage().rss - before) / 2 ** 20;
    expect(grownMiB).toBeLessThan(200);
  });
});
