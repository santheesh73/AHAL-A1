// Integration: a real git repo + a real scip-typescript run, then the pure resolver on top.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  classifyFile,
  createModuleResolver,
  createParser,
  decodeScipIndex,
  extractSites,
} from '@ahal/core-parser';

import {
  addWorktree,
  countCommits,
  createJobDir,
  diffU0,
  firstParentLog,
  git,
  listFiles,
  loadGrammarBytes,
  readSourceFiles,
  removeWorktree,
  runScipTypescript,
  showFile,
  type JobDir,
} from '../src/index.js';

let job: JobDir;
let repo: string;
let first = '';
let second = '';

beforeAll(async () => {
  job = await createJobDir('ahal-indexer-int-');
  repo = join(job.path, 'repo');
  await mkdir(join(repo, 'src'), { recursive: true });
  await git(job.path, ['init', '--quiet', '-b', 'main', repo]);
  await git(repo, ['config', 'user.email', 'test@example.invalid']);
  await git(repo, ['config', 'user.name', 'test']);
  await writeFile(join(repo, 'package.json'), '{ "name": "demo", "version": "1.0.0" }');
  await writeFile(
    join(repo, 'tsconfig.json'),
    '{ "compilerOptions": { "strict": true, "module": "esnext", "target": "es2022", "moduleResolution": "bundler" }, "include": ["src"] }',
  );
  await writeFile(
    join(repo, 'src/util.ts'),
    'export function helper(n: number) { return n + 1; }\nexport class Box { open() { return helper(1); } }\n',
  );
  await writeFile(
    join(repo, 'src/main.ts'),
    "import { helper, Box } from './util';\nexport function main() { helper(2); new Box().open(); }\n",
  );
  await git(repo, ['add', '.']);
  await git(repo, ['commit', '--quiet', '-m', 'feat: initial (#1)']);
  first = (await git(repo, ['rev-parse', 'HEAD'])).trim();
  await writeFile(
    join(repo, 'src/main.ts'),
    "import { helper, Box } from './util';\nexport function main() { helper(2); helper(3); new Box().open(); }\n",
  );
  await git(repo, ['commit', '--quiet', '-am', 'fix: call twice (#2)']);
  second = (await git(repo, ['rev-parse', 'HEAD'])).trim();
}, 120_000);

afterAll(async () => {
  await job?.cleanup();
});

describe('git plumbing', () => {
  it('lists, shows, diffs and logs', async () => {
    expect(await listFiles(repo, second)).toEqual([
      'package.json',
      'src/main.ts',
      'src/util.ts',
      'tsconfig.json',
    ]);
    expect(await showFile(repo, first, 'src/main.ts')).toContain('helper(2); new Box()');
    expect(await showFile(repo, first, 'nope.ts')).toBeNull();
    expect(await diffU0(repo, first, second)).toContain('@@ -2 +2 @@');
    const log = await firstParentLog(repo, second, 5);
    expect(log.map((c) => c.subject)).toEqual(['fix: call twice (#2)', 'feat: initial (#1)']);
    expect(log[0]!.parents).toEqual([first]);
    expect(await countCommits(repo, `${first}..${second}`)).toBe(1);
    const wt = join(job.path, 'wt');
    await addWorktree(repo, wt, first);
    expect(await readFile(join(wt, 'src/main.ts'), 'utf8')).toContain('helper(2); new Box()');
    await removeWorktree(repo, wt);
    await expect(git(repo, ['no-such-command'])).rejects.toThrow('git no-such-command failed');
  });
});

describe('scip-typescript + two-tier resolver', () => {
  it('indexes the repo and resolves calls SEMANTIC through SCIP', async () => {
    const output = join(job.path, 'index.scip');
    const run = await runScipTypescript({
      cwd: repo,
      output,
      workspaces: 'none',
      maxOldSpaceMb: 1024,
      timeoutMs: 120_000,
    });
    expect(run.ok).toBe(true);
    expect(run.indexBytes).toBeGreaterThan(0);
    expect(run.durationMs).toBeGreaterThan(0);

    const scip = decodeScipIndex(new Uint8Array(await readFile(output)));
    expect(scip.hasDocument('src/main.ts')).toBe(true);

    const parser = await createParser(await loadGrammarBytes());
    const { files } = await readSourceFiles(repo, ['src/main.ts', 'src/util.ts']);
    const sites = files.map((f) => extractSites(f.path, parser.parse(f.path, f.text)!));
    const ctx = {
      scip,
      modules: createModuleResolver({ files: files.map((f) => f.path) }),
      declarations: new Map(sites.map((s) => [s.path, s.declarations])),
    };
    const main = classifyFile(
      ctx,
      sites.find((s) => s.path === 'src/main.ts')!,
    );
    expect(main.map((c) => [c.site.callee, c.resolution, c.target])).toEqual([
      ['helper', 'SEMANTIC', 'src/util.ts#helper'],
      ['helper', 'SEMANTIC', 'src/util.ts#helper'],
      ['new Box().open', 'SEMANTIC', 'src/util.ts#Box.open'],
      ['Box', 'SEMANTIC', 'src/util.ts#Box'],
    ]);
  }, 180_000);
});
