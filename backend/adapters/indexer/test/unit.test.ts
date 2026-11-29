import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  createJobDir,
  detectPackageManager,
  discoverPathAliases,
  discoverWorkspacePackages,
  installCommand,
  isSourcePath,
  packageManagerEnv,
  parseVmHwm,
  parseYarnPath,
  prNumberFromSubject,
  readSourceFiles,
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

  it('never runs lifecycle scripts when installing', () => {
    expect(installCommand('pnpm')[1]).toContain('--ignore-scripts');
    expect(installCommand('yarn')[1]).toContain('--mode=skip-build');
    expect(installCommand('npm')[1]).toContain('--ignore-scripts');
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

  it('discovers workspace packages, scoped tsconfig aliases and the package manager', async () => {
    await withJobDir(async (root) => {
      await mkdir(join(root, 'packages/core'), { recursive: true });
      await mkdir(join(root, 'apps/web'), { recursive: true });
      await writeFile(
        join(root, 'package.json'),
        '{ "name": "root", "packageManager": "yarn@4.0.0" }',
      );
      await writeFile(join(root, 'packages/core/package.json'), '{ "name": "@acme/core" }');
      await writeFile(join(root, 'apps/web/package.json'), '{ "private": true }');
      await writeFile(
        join(root, 'apps/web/tsconfig.json'),
        '{ // web\n "compilerOptions": { "baseUrl": ".", "paths": { "~/*": ["./src/*"], "@lib/*": ["../../packages/lib/*"], }, }, }',
      );
      await writeFile(join(root, 'tsconfig.json'), '{ "compilerOptions": {} }');
      const files = [
        'package.json',
        'packages/core/package.json',
        'apps/web/package.json',
        'apps/web/tsconfig.json',
        'tsconfig.json',
        'node_modules/x/package.json',
      ];
      expect(await discoverWorkspacePackages(root, files)).toEqual([
        { name: '@acme/core', dir: 'packages/core' },
        { name: 'root', dir: '' },
      ]);
      expect(await discoverPathAliases(root, files)).toEqual([
        { pattern: '~/*', targets: ['apps/web/src/*'], scope: 'apps/web' },
        { pattern: '@lib/*', targets: ['packages/lib/*'], scope: 'apps/web' },
      ]);
      expect(await detectPackageManager(root, files)).toBe('yarn');
      expect(await detectPackageManager(root, ['pnpm-lock.yaml'])).toBe('pnpm');
      expect(await detectPackageManager(join(root, 'missing'), [])).toBe('npm');
    });
  });

  it('shims a vendored Yarn release onto PATH', async () => {
    expect(
      parseYarnPath('nodeLinker: node-modules\nyarnPath: .yarn/releases/yarn-4.12.0.cjs\n'),
    ).toBe('.yarn/releases/yarn-4.12.0.cjs');
    expect(parseYarnPath("yarnPath: '.yarn/r.cjs'")).toBe('.yarn/r.cjs');
    expect(parseYarnPath('nodeLinker: pnp')).toBeNull();
    await withJobDir(async (root) => {
      expect(await packageManagerEnv(root, join(root, 'bin'))).toEqual({
        COREPACK_ENABLE_DOWNLOAD_PROMPT: '0',
      });
      await writeFile(join(root, '.yarnrc.yml'), 'yarnPath: .yarn/releases/yarn.cjs\n');
      const env = await packageManagerEnv(root, join(root, 'bin'));
      expect(env.PATH?.startsWith(join(root, 'bin'))).toBe(true);
      const { readFile } = await import('node:fs/promises');
      expect(await readFile(join(root, 'bin/yarn'), 'utf8')).toContain(
        join(root, '.yarn/releases/yarn.cjs'),
      );
    });
  });

  it('reads source files with a size budget', async () => {
    await withJobDir(async (root) => {
      await writeFile(join(root, 'a.ts'), 'export const a = 1;');
      await writeFile(join(root, 'big.ts'), 'x'.repeat(50));
      const r = await readSourceFiles(root, ['a.ts', 'big.ts', 'missing.ts'], { maxBytes: 40 });
      expect(r.files).toEqual([{ path: 'a.ts', text: 'export const a = 1;' }]);
      expect(r.skipped).toEqual(['big.ts', 'missing.ts']);
      expect(r.bytes).toBe(19);
    });
  });
});
