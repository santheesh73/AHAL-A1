import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import type { GraphEdge, GraphSnapshot, GraphSymbol } from '@ahal/core-graph';

import { childEnv, nodeExec, nodeFs } from '../mutation/exec.js';
import {
  mutateRanges,
  parseMutationReport,
  structuralLabels,
  vitestDurations,
  type ChangedSymbol,
} from '../mutation/report.js';
import {
  MUTATION_REPORT,
  pmCommands,
  redact,
  runT1,
  tail,
  STRYKER_CONFIG,
  SUITE_REPORT,
  type Exec,
  type ExecResult,
  type RunnerFs,
} from '../mutation/runner.js';

const sym = (
  id: string,
  start: number,
  end: number,
  over: Partial<GraphSymbol> = {},
): GraphSymbol => ({
  id,
  name: id.split('#')[1] ?? id,
  kind: 'function',
  file: id.split('#')[0]!,
  lineStart: start,
  lineEnd: end,
  isExported: true,
  isTest: false,
  ...over,
});
const call = (src: string, dst: string): GraphEdge => ({
  src,
  dst,
  kind: 'call',
  resolution: 'SYNTACTIC',
  reason: null,
  line: 1,
});

// test/a.test.ts#t → src/a.ts#a → src/b.ts#b; src/c.ts#c unreachable.
const head: GraphSnapshot = {
  commitSha: 'h',
  symbols: [
    sym('src/a.ts#a', 1, 5),
    sym('src/b.ts#B', 1, 20, { kind: 'class' }),
    sym('src/b.ts#B.m', 3, 8, { kind: 'method' }),
    sym('src/c.ts#c', 1, 3),
    sym('src/t.ts#T', 1, 2, { kind: 'export' }),
    sym('test/a.test.ts#t', 1, 9, { isTest: true }),
  ],
  edges: [call('test/a.test.ts#t', 'src/a.ts#a'), call('src/a.ts#a', 'src/b.ts#B.m')],
};
const changed = (id: string, over: Partial<ChangedSymbol> = {}): ChangedSymbol => ({
  symbolId: id,
  file: id.split('#')[0]!,
  kind: head.symbols.find((s) => s.id === id)?.kind ?? 'function',
  isTest: false,
  change: 'modified',
  ...over,
});

describe('mutation report parsing', () => {
  it('mutates changed code symbols once (outermost range), never tests, deletions or exports', () => {
    expect(
      mutateRanges(
        [
          changed('src/b.ts#B.m'),
          changed('src/b.ts#B'),
          changed('src/c.ts#c'),
          changed('src/t.ts#T'),
          changed('test/a.test.ts#t', { isTest: true }),
          changed('src/gone.ts#g', { change: 'deleted' }),
          changed('src/missing.ts#m'),
        ],
        head,
      ),
    ).toEqual({
      mutate: ['src/b.ts:1-20', 'src/c.ts:1-3'],
      symbols: ['src/b.ts#B', 'src/b.ts#B.m', 'src/c.ts#c'],
      skipped: [],
    });
  });

  it('leaves out files whose paths Stryker would read as globs, and reports them', () => {
    const globbed = 'routes/[postId]/+page.ts#load';
    const withGlob: GraphSnapshot = { ...head, symbols: [...head.symbols, sym(globbed, 5, 18)] };
    expect(mutateRanges([changed(globbed), changed('src/c.ts#c')], withGlob)).toEqual({
      mutate: ['src/c.ts:1-3'],
      symbols: ['src/c.ts#c'],
      skipped: ['routes/[postId]/+page.ts'],
    });
  });

  it('counts mutants and maps killing test IDs to repo-relative files', () => {
    const report = {
      files: {
        '/wt/src/b.ts': {
          mutants: [
            {
              id: '1',
              status: 'Killed',
              killedBy: ['t1', 't2', 'nope'],
              location: { start: { line: 4 } },
            },
            { id: '2', status: 'Survived' },
            { id: '3', status: 'NoCoverage' },
            { id: '4', status: 'Timeout' },
            { id: '5', status: 'CompileError' },
          ],
        },
        'src/c.ts': { mutants: [{ id: '6', status: 'Killed', killedBy: ['t2'] }] },
      },
      testFiles: {
        '/wt/test/a.test.ts': { tests: [{ id: 't1', name: 'a' }] },
        './test/b.test.ts': { tests: [{ id: 't2', name: 'b' }, { name: 'no id' }] },
      },
    };
    expect(parseMutationReport(JSON.stringify(report), '/wt/')).toEqual({
      mutants: { total: 6, killed: 2, survived: 1, noCoverage: 1, timeout: 1, other: 1 },
      killingTests: ['test/a.test.ts', 'test/b.test.ts'],
      killed: [
        { file: 'src/b.ts', line: 4, tests: ['test/a.test.ts', 'test/b.test.ts'] },
        { file: 'src/c.ts', line: 0, tests: ['test/b.test.ts'] },
      ],
    });
    expect(parseMutationReport('{}', '/wt').mutants.total).toBe(0);
  });

  it('labels the files on the shortest head-graph path from the killing test to the mutant', () => {
    expect(
      structuralLabels(head, [
        { file: 'src/b.ts', line: 5, tests: ['test/a.test.ts'] },
        { file: 'src/b.ts', line: 6, tests: ['test/a.test.ts'] },
        { file: 'src/c.ts', line: 2, tests: ['test/a.test.ts'] },
      ]),
    ).toEqual(['src/a.ts', 'src/b.ts']);
    // A mutant outside every symbol targets its file; a test file without symbols starts from the file itself.
    const fileLevel: GraphSnapshot = {
      commitSha: 'f',
      symbols: [sym('src/x.ts', 1, 9, { kind: 'file' })],
      edges: [call('test/x.test.ts', 'src/x.ts')],
    };
    expect(
      structuralLabels(fileLevel, [{ file: 'src/x.ts', line: 3, tests: ['test/x.test.ts'] }]),
    ).toEqual(['src/x.ts']);
  });

  it('sums vitest JSON durations per file', () => {
    const json = JSON.stringify({
      testResults: [
        { name: '/wt/test/a.test.ts', startTime: 100, endTime: 350 },
        { name: '/wt/test/a.test.ts', startTime: 400, endTime: 450 },
        { name: '/wt/test/b.test.ts', startTime: 10, endTime: 5 },
        { name: '/wt/test/c.test.ts' },
      ],
    });
    expect(vitestDurations(json, '/wt')).toEqual({ 'test/a.test.ts': 300, 'test/b.test.ts': 0 });
  });
});

describe('runT1', () => {
  const ok: ExecResult = { code: 0, stdout: '', stderr: '', timedOut: false };
  const mutationJson = JSON.stringify({
    files: {
      'src/b.ts': {
        mutants: [
          { status: 'Killed', killedBy: ['t1'], location: { start: { line: 5 } } },
          { status: 'Survived' },
        ],
      },
    },
    testFiles: { 'test/a.test.ts': { tests: [{ id: 't1' }] } },
  });
  const suiteJson = JSON.stringify({
    testResults: [{ name: '/w/t1-000000000000/test/a.test.ts', startTime: 0, endTime: 40 }],
  });
  const wt = '/w/t1-000000000000';

  function harness(files: Record<string, string>, fail: Record<string, Partial<ExecResult>> = {}) {
    const calls: string[] = [];
    const store = new Map(Object.entries(files));
    const exec: Exec = vi.fn((cmd: string, args: readonly string[]) => {
      const line = [cmd, ...args].join(' ');
      calls.push(line);
      if (line.includes('vitest run') && store.has('suite'))
        store.set(`${wt}/${SUITE_REPORT}`, store.get('suite')!);
      if (line.includes('stryker run') && store.has('mutation'))
        store.set(`${wt}/${MUTATION_REPORT}`, store.get('mutation')!);
      const key = Object.keys(fail).find((k) => line.includes(k));
      return Promise.resolve({ ...ok, ...(key ? fail[key] : {}) });
    });
    const fs: RunnerFs = {
      exists: (p) => Promise.resolve(store.has(p)),
      readFile: (p) =>
        store.has(p) ? Promise.resolve(store.get(p)!) : Promise.reject(new Error(p)),
      writeFile: (p, d) => {
        store.set(p, d);
        return Promise.resolve();
      },
    };
    let t = 0;
    const input = {
      clone: '/clone',
      sha: '0'.repeat(40),
      changed: [changed('src/b.ts#B.m')],
      head,
      workRoot: '/w/',
    };
    return {
      calls,
      store,
      run: (over = {}) => runT1({ ...input, ...over }, exec, fs, () => (t += 10)),
    };
  }

  it('installs, times the suite, mutates the changed symbols and labels from the report', async () => {
    const h = harness({
      [`${wt}/node_modules/vitest/package.json`]: '{}',
      [`${wt}/pnpm-lock.yaml`]: '',
      [`${wt}/pnpm-workspace.yaml`]: '',
      suite: suiteJson,
      mutation: mutationJson,
    });
    const out = await h.run();
    expect(out).toEqual({
      status: 'ok',
      error: null,
      mutants: { total: 2, killed: 1, survived: 1, noCoverage: 0, timeout: 0, other: 0 },
      killingTests: ['test/a.test.ts'],
      structural: ['src/a.ts', 'src/b.ts'],
      durations: { 'test/a.test.ts': 40 },
      wallMs: 10,
    });
    expect(h.calls).toEqual([
      `git -C /clone worktree add --detach --force ${wt} ${'0'.repeat(40)}`,
      'corepack pnpm install --frozen-lockfile --ignore-scripts',
      'corepack pnpm add -D -w --ignore-scripts @stryker-mutator/core@10.1.1 @stryker-mutator/vitest-runner@10.1.1',
      `corepack pnpm exec vitest run --reporter=json --outputFile=${wt}/${SUITE_REPORT}`,
      `corepack pnpm exec stryker run ${STRYKER_CONFIG}`,
      `git -C /clone worktree remove --force ${wt}`,
    ]);
    expect(JSON.parse(h.store.get(`${wt}/${STRYKER_CONFIG}`)!)).toMatchObject({
      mutate: ['src/b.ts:3-8'],
      coverageAnalysis: 'perTest',
      testRunner: 'vitest',
      vitest: { pool: 'forks' },
      inPlace: true,
    });
  });

  it('reports failures as outcomes and always removes the worktree', async () => {
    const noMutants = await harness({}).run({
      changed: [changed('test/a.test.ts#t', { isTest: true })],
    });
    expect(noMutants).toMatchObject({ status: 'no_mutants', killingTests: [] });
    const globOnly = await harness({}).run({
      changed: [changed('src/[id].ts#f')],
      head: { ...head, symbols: [...head.symbols, sym('src/[id].ts#f', 1, 4)] },
    });
    expect(globOnly).toMatchObject({
      status: 'no_mutants',
      error: 'changed code only in paths Stryker reads as globs: src/[id].ts',
    });

    const worktree = await harness(
      {},
      { 'worktree add': { code: 128, stderr: 'fatal: bad sha' } },
    ).run();
    expect(worktree).toMatchObject({ status: 'failed', error: 'worktree: fatal: bad sha' });

    const noLock = harness({});
    expect(await noLock.run()).toMatchObject({
      status: 'failed',
      error: expect.stringMatching(/no lockfile/),
    });
    expect(noLock.calls.at(-1)).toContain('worktree remove');

    // git cannot remove the worktree (for example a slow node_modules delete): delete it and prune
    const stuck = harness({}, { 'worktree remove': { code: 1, stderr: 'timeout' } });
    await stuck.run();
    expect(stuck.calls.slice(-3)).toEqual([
      `git -C /clone worktree remove --force ${wt}`,
      `rm -rf ${wt}`,
      'git -C /clone worktree prune',
    ]);

    const install = harness(
      { [`${wt}/yarn.lock`]: '', [`${wt}/package.json`]: '{"packageManager":"yarn@4.5.0"}' },
      {
        'yarn install': { code: 1, stderr: 'a\nb\nYN0028: lockfile would be modified' },
      },
    );
    expect(await install.run()).toMatchObject({
      status: 'failed',
      error: 'install: exit 1: a | b | YN0028: lockfile would be modified',
    });

    const slow = harness(
      {
        [`${wt}/node_modules/vitest/package.json`]: '{}',
        [`${wt}/package-lock.json`]: '',
        suite: suiteJson,
      },
      { 'stryker run': { timedOut: true, code: null } },
    );
    expect(await slow.run()).toMatchObject({
      status: 'failed',
      error: 'stryker: timed out after 30 min',
      durations: { 'test/a.test.ts': 40 },
    });
    expect(slow.calls).toContain('npx --no-install stryker run .ahal-stryker.config.json');

    const empty = harness({
      [`${wt}/node_modules/vitest/package.json`]: '{}',
      [`${wt}/yarn.lock`]: '',
      [`${wt}/package.json`]: '{}',
      mutation: '{"files":{}}',
    });
    expect(await empty.run()).toMatchObject({ status: 'no_mutants', durations: null });
    expect(empty.calls[1]).toBe('corepack yarn install --frozen-lockfile --ignore-scripts');

    const jest = harness({ [`${wt}/package-lock.json`]: '' });
    expect(await jest.run()).toMatchObject({
      status: 'failed',
      error: 'the test suite does not use vitest (T1 runs Stryker with its vitest runner only)',
    });
    expect(jest.calls.some((c) => c.includes('stryker'))).toBe(false);

    const crash = harness(
      { [`${wt}/node_modules/vitest/package.json`]: '{}', [`${wt}/package-lock.json`]: '' },
      {
        'stryker run': {
          code: 1,
          stderr: 'Arguments: run x\nOutput:',
          stdout: 'INFO starting\nERROR Stryker could not load vitest.config.ts\nINFO done',
        },
      },
    );
    expect(await crash.run()).toMatchObject({
      status: 'failed',
      error: 'stryker: exit 1: ERROR Stryker could not load vitest.config.ts',
    });
  });

  it('builds the package-manager command lines', () => {
    expect(pmCommands('yarn').install).toEqual([
      'corepack',
      ['yarn', 'install', '--immutable', '--mode=skip-build'],
    ]);
    expect(pmCommands('yarn').addStryker).toEqual([
      'corepack',
      [
        'yarn',
        'add',
        '-D',
        '--mode=skip-build',
        '@stryker-mutator/core@10.1.1',
        '@stryker-mutator/vitest-runner@10.1.1',
      ],
    ]);
    expect(pmCommands('yarn1', true).addStryker[1].slice(0, 4)).toEqual([
      'yarn',
      'add',
      '-D',
      '-W',
    ]);
    expect(pmCommands('npm').install).toEqual(['npm', ['ci', '--ignore-scripts']]);
    expect(pmCommands('npm').addStryker[1][0]).toBe('install');
    expect(pmCommands('pnpm').addStryker[1].slice(0, 4)).toEqual([
      'pnpm',
      'add',
      '-D',
      '--ignore-scripts',
    ]);
  });
});

describe('real process and file system', () => {
  it('runs a command, times one out and reports a missing binary', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'ahal-t1-'));
    try {
      expect(
        await nodeExec(process.execPath, ['-e', 'console.log("hi"); console.error("e")'], {
          cwd,
          timeoutMs: 10_000,
        }),
      ).toEqual({
        code: 0,
        stdout: 'hi\n',
        stderr: 'e\n',
        timedOut: false,
      });
      const slow = await nodeExec(process.execPath, ['-e', 'setTimeout(() => {}, 20000)'], {
        cwd,
        timeoutMs: 200,
      });
      expect(slow.timedOut).toBe(true);
      const missing = await nodeExec('ahal-no-such-binary', [], { cwd, timeoutMs: 1000 });
      expect(missing.code).toBeNull();
      writeFileSync(join(cwd, 'f.txt'), 'x');
      expect(await nodeFs.exists(join(cwd, 'f.txt'))).toBe(true);
      expect(await nodeFs.exists(join(cwd, 'g.txt'))).toBe(false);
      await nodeFs.writeFile(join(cwd, 'g.txt'), 'y');
      expect(await nodeFs.readFile(join(cwd, 'g.txt'))).toBe('y');
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });
});

describe('tail', () => {
  it('keeps the error line, not the warnings around it', () => {
    const out = [
      '05:04:29 (1) WARN DisableTypeChecksPreprocessor Unable to disable type checking ParseError: Parse error in x.html',
      'Error: Something went wrong in the initial test run',
      'Error: Cannot find module .prisma/client',
    ].join('\n');
    expect(tail('', out)).toBe(
      'Error: Something went wrong in the initial test run | Error: Cannot find module .prisma/client',
    );
  });

  it('drops yarn peer-dependency warnings and falls back to the last lines', () => {
    const err = [
      '➤ YN0002: │ @calcom/ee@workspace doesn’t provide react, requested by @hookform/error-message',
      '➤ YN0028: │ The lockfile would have been modified by this install, which is explicitly forbidden.',
      '➤ YN0000: · Failed with errors in 3s',
    ].join('\n');
    expect(tail(err)).toBe(
      '➤ YN0028: │ The lockfile would have been modified by this install, which is explicitly forbidden. | ➤ YN0000: · Failed with errors in 3s',
    );
  });
});

describe('redact', () => {
  it('replaces the checkout paths and strips colour codes', () => {
    const msg = tail('', '\u001b[91mERROR\u001b[39m Failed to load /w/root/t1-abc/src/a.test.ts');
    expect(redact(msg, ['/w/root/t1-abc', '/w/root'])).toBe(
      'ERROR Failed to load <worktree>/src/a.test.ts',
    );
  });
});

describe('childEnv', () => {
  it('passes tool, registry and proxy variables, never credentials', () => {
    const env = childEnv(
      {
        PATH: '/bin',
        HOME: '/h',
        COREPACK_NPM_REGISTRY: 'https://registry.npmjs.org',
        HTTPS_PROXY: 'http://proxy',
        DATABASE_URL: 'postgres://secret',
        GITHUB_TOKEN: 'ghp_x',
        AWS_SECRET_ACCESS_KEY: 'k',
      },
      { CI: '1' },
    );
    expect(env).toEqual({
      PATH: '/bin',
      HOME: '/h',
      COREPACK_NPM_REGISTRY: 'https://registry.npmjs.org',
      HTTPS_PROXY: 'http://proxy',
      CI: '1',
    });
  });
});
