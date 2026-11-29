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
  isSourcePath,
  packageManagerEnv,
  parseVmHwm,
  parseYarnPath,
  pickExport,
  prNumberFromSubject,
  readSourceFiles,
  shellQuote,
  stripJsonc,
  withJobDir,
} from '../src/index.js';

describe('pure helpers', () => {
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
        expect(r.bytes).toBe(19);
      } finally {
        await outside.cleanup();
      }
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
