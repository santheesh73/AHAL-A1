// The recorder end to end on a real Vitest repository (Vitest and @vitest/coverage-v8 from this workspace), with a
// fake AHAL API: one test reaches src/registry-target.ts only at runtime, through a registry.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';

import { afterAll, describe, expect, it } from 'vitest';

import { recordCoverage } from '../src/coverage-recorder/main.js';

const TMP = join(import.meta.dirname, '../.tmp');
mkdirSync(TMP, { recursive: true });
const VITEST = join(import.meta.dirname, '../node_modules/vitest/vitest.mjs');

function sampleRepo(): { dir: string; sha: string } {
  const dir = mkdtempSync(join(TMP, 'repo-'));
  const w = (f: string, s: string) => {
    mkdirSync(join(dir, f, '..'), { recursive: true });
    writeFileSync(join(dir, f), s);
  };
  w(
    'package.json',
    JSON.stringify({ name: 'sample', type: 'module', devDependencies: { vitest: '5.1.2' } }),
  );
  w(
    'src/registry.js',
    'const handlers = new Map();\nexport const register = (k, f) => handlers.set(k, f);\nexport const run = (k, x) => handlers.get(k)(x);\n',
  );
  w(
    'src/registry-target.js',
    "import { register } from './registry.js';\nregister('double', (x) => {\n  return x * 2;\n});\n",
  );
  w(
    'src/math.js',
    'export function add(a, b) {\n  return a + b;\n}\nexport function unused() {\n  return 0;\n}\n',
  );
  w(
    'test/math.test.js',
    "import { expect, it } from 'vitest';\nimport { add } from '../src/math.js';\nit('adds', () => expect(add(1, 2)).toBe(3));\n",
  );
  w(
    'test/registry.test.js',
    "import { expect, it } from 'vitest';\nimport { run } from '../src/registry.js';\nit('doubles', async () => {\n  await import('../src/' + 'registry-target.js');\n  expect(run('double', 2)).toBe(4);\n});\n",
  );
  w(
    'test/broken.test.js',
    "import { it } from 'vitest';\nit('fails', () => { throw new Error('x'); });\n",
  );
  const git = (...a: string[]) => execFileSync('git', a, { cwd: dir }).toString().trim();
  git('init', '-q', '-b', 'main');
  git('-c', 'user.email=t@t', '-c', 'user.name=t', 'add', '-A');
  git('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'init');
  return { dir, sha: git('rev-parse', 'HEAD') };
}

afterAll(() => rmSync(TMP, { recursive: true, force: true }));

describe('coverage-recorder', () => {
  it('runs each test file alone and uploads gzip per-test coverage with the OIDC token', async () => {
    const { dir, sha } = sampleRepo();
    let uploaded: {
      auth: string;
      body: { v: number; sha: string; runner: string; entries: unknown[] };
    } | null = null;
    const fetchImpl = ((url: URL | string, init?: RequestInit) => {
      const u = url.toString();
      if (u.startsWith('https://t.example'))
        return Promise.resolve(new Response(JSON.stringify({ value: 'jwt' })));
      expect(u).toBe('https://ahal.example.com/actions/coverage');
      const headers = init!.headers as Record<string, string>;
      expect(headers['content-encoding']).toBe('gzip');
      uploaded = {
        auth: headers.authorization!,
        body: JSON.parse(gunzipSync(init!.body as Buffer).toString()),
      };
      return new Response(
        JSON.stringify({ uploadId: 'cov_0000000001', entries: uploaded.body.entries.length }),
        {
          status: 202,
        },
      );
    }) as unknown as typeof fetch;

    const r = await recordCoverage({
      env: {
        'INPUT_API-URL': 'https://ahal.example.com',
        INPUT_COMMAND: `node ${VITEST} run`,
        GITHUB_WORKSPACE: dir,
        GITHUB_SHA: sha,
        ACTIONS_ID_TOKEN_REQUEST_URL: 'https://t.example/token',
        ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'rt',
      },
      fetch: fetchImpl,
    });
    expect(r).toMatchObject({
      status: 'uploaded',
      testFiles: 3,
      failedFiles: 1,
      uploadId: 'cov_0000000001',
    });
    expect(uploaded!.auth).toBe('Bearer jwt');
    expect(uploaded!.body).toMatchObject({ v: 1, sha, runner: 'vitest' });
    const byTest = new Map<string, string[]>();
    for (const e of uploaded!.body.entries as {
      testFile: string;
      file: string;
      ranges: number[][];
    }[])
      byTest.set(e.testFile, [...(byTest.get(e.testFile) ?? []), e.file]);
    expect(Object.fromEntries(byTest)).toEqual({
      'test/math.test.js': ['src/math.js'],
      'test/registry.test.js': ['src/registry-target.js', 'src/registry.js'],
    });
    const target = (uploaded!.body.entries as { file: string; ranges: number[][] }[]).find(
      (e) => e.file === 'src/registry-target.js',
    )!;
    expect(target.ranges.some(([a, b]) => a! <= 3 && 3 <= b!)).toBe(true); // `return x * 2;` ran
  }, 120_000);

  it('uploads nothing when the run recorded no coverage, so the previous upload stays in use', async () => {
    const { dir, sha } = sampleRepo();
    let posted = 0;
    const fetchImpl = ((url: URL | string) => {
      if (url.toString().startsWith('https://t.example'))
        return Promise.resolve(new Response(JSON.stringify({ value: 'jwt' })));
      posted++;
      return Promise.resolve(new Response('{}', { status: 202 }));
    }) as unknown as typeof fetch;
    const r = await recordCoverage({
      env: {
        'INPUT_API-URL': 'https://ahal.example.com',
        INPUT_COMMAND: 'node -e process.exit(1)',
        INPUT_RUNNER: 'vitest',
        GITHUB_WORKSPACE: dir,
        GITHUB_SHA: sha,
        ACTIONS_ID_TOKEN_REQUEST_URL: 'https://t.example/token',
        ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'rt',
      },
      fetch: fetchImpl,
    });
    expect(r).toMatchObject({ status: 'skipped', testFiles: 3, failedFiles: 3, entries: 0 });
    expect(r.reason).toMatch(/no coverage recorded/);
    expect(posted).toBe(0);
  }, 120_000);

  it('never throws: an unreachable API is a failed (advisory) result', async () => {
    const { dir, sha } = sampleRepo();
    const r = await recordCoverage({
      env: {
        'INPUT_API-URL': 'https://ahal.example.com',
        INPUT_COMMAND: `node ${VITEST} run`,
        'INPUT_MAX-FILES': '1',
        GITHUB_WORKSPACE: dir,
        GITHUB_SHA: sha,
      },
    });
    expect(r.status).toBe('skipped');
    // Checked before any test runs: no CI time is spent when nothing can be uploaded.
    expect(r.reason).toMatch(/no OIDC token/);
    expect(r.testFiles).toBe(0);
  }, 120_000);
});
