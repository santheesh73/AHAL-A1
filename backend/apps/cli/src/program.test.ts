import { describe, expect, it, vi } from 'vitest';

import type { AnalyzeRepoOptions, AnalyzeRepoResult, IndexedRepo } from '@ahal/indexer';

import type { HistoryDeps } from './history.js';
import { buildProgram, FAILURE_EXIT_CODE, type Deps } from './program.js';
import { reportJson, reportText, timingsText } from './report.js';

class Exit extends Error {
  constructor(readonly code: number) {
    super(`exit ${code}`);
  }
}

const indexTimings = { layoutMs: 1, installMs: 0, scipMs: 2, readMs: 3, parseMs: 4, totalMs: 10 };
const indexStats = {
  sourceFiles: 2,
  tooLarge: 0,
  overBudget: 0,
  scipRan: true,
  scipOk: true,
  scipDocuments: 2,
  symbols: 5,
  edges: 3,
  unresolvedEdges: 1,
};
const loc = (symbol: string, line: number) => ({ symbol, file: symbol.split('#')[0]!, line });

const result: AnalyzeRepoResult = {
  baseSha: 'a'.repeat(40),
  headSha: 'b'.repeat(40),
  diff: [],
  impact: {
    changed: [
      {
        symbolId: 'src/util.ts#helper',
        name: 'helper',
        kind: 'function',
        file: 'src/util.ts',
        line: 1,
        depth: 0,
        isChanged: true,
        change: 'modified',
        isPublicSurface: true,
        isTest: false,
        evidence: [],
      },
    ],
    affected: [
      {
        symbolId: 'src/main.ts#main',
        name: 'main',
        kind: 'function',
        file: 'src/main.ts',
        line: 2,
        depth: 1,
        isChanged: false,
        change: null,
        isPublicSurface: false,
        isTest: false,
        evidence: [
          {
            edgeKind: 'call',
            resolution: 'SEMANTIC',
            from: loc('src/main.ts#main', 2),
            to: loc('src/util.ts#helper', 1),
          },
        ],
      },
    ],
    unresolved: {
      count: 1,
      byReason: {
        computed_call: 1,
        dynamic_import: 0,
        eval: 0,
        parse_timeout: 0,
        unsupported_syntax: 0,
        untyped_any: 0,
      },
      samples: [{ ...loc('src/main.ts#main', 3), reason: 'computed_call' }],
    },
    stats: {
      changedFiles: 1,
      binaryFiles: 0,
      changedSymbols: 1,
      affectedSymbols: 1,
      maxDepthReached: 1,
      maxDepth: 6,
    },
  },
  timings: {
    resolveMs: 1,
    checkoutMs: 2,
    baseIndex: indexTimings,
    diffMs: 3,
    headIndex: indexTimings,
    impactMs: 4,
    reportMs: 5,
    totalMs: 50,
  },
  report: null,
  baseFiles: ['src/main.ts', 'src/util.ts'],
  headSnapshot: { commitSha: 'b'.repeat(40), symbols: [], edges: [] },
  baseIndexed: {
    snapshot: { commitSha: 'a'.repeat(40), symbols: [], edges: [] },
    layout: { files: [], workspacePackages: [], aliases: [] },
    timings: indexTimings,
    stats: indexStats,
  },
  stats: { base: indexStats, head: { ...indexStats, scipRan: false }, diffFiles: 1 },
};

const indexed = {
  snapshot: { commitSha: 'c'.repeat(40), symbols: [], edges: [] },
  stats: indexStats,
  timings: indexTimings,
  layout: { files: [], workspacePackages: [], aliases: [] },
} satisfies IndexedRepo;

function run(args: string[], overrides: Partial<Deps> = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const deps: Deps = {
    analyzeRepo: vi.fn(() => Promise.resolve(result)),
    indexCommit: vi.fn(() => Promise.resolve(indexed)),
    writeFile: vi.fn(() => Promise.resolve()),
    history: () => Promise.reject(new Error('history deps not used here')),
    backtest: () => Promise.reject(new Error('backtest deps not used here')),
    outcomes: () => Promise.reject(new Error('outcomes deps not used here')),
    ops: () => Promise.reject(new Error('ops deps not used here')),
    calibration: () => Promise.reject(new Error('calibration deps not used here')),
    ...overrides,
  };
  const program = buildProgram(
    '0.0.0',
    {
      out: (l) => out.push(l),
      err: (l) => err.push(l),
      exit: (code) => {
        throw new Exit(code);
      },
    },
    deps,
  );
  return program.parseAsync(['node', 'ahal', ...args]).then(
    () => ({ out, err, code: 0, deps }),
    (e: unknown) => ({
      out,
      err,
      code: e instanceof Exit ? e.code : (e as { exitCode: number }).exitCode,
      deps,
    }),
  );
}

describe('ahal CLI', () => {
  it('prints its version', async () => {
    expect(await run(['--version'])).toMatchObject({ out: ['0.0.0'], code: 0 });
  });

  it('outcomes export passes its filters and reports the line count', async () => {
    const exportOutcomes = vi.fn(() => Promise.resolve(3));
    const r = await run(
      ['outcomes', 'export', '--out', 'o.jsonl', '--repo', 'repo_1', '--closed-only'],
      { outcomes: () => Promise.resolve({ exportOutcomes }) },
    );
    expect(r).toMatchObject({ code: 0, out: ['3 outcome window(s) → o.jsonl'] });
    expect(exportOutcomes).toHaveBeenCalledWith({
      out: 'o.jsonl',
      repoId: 'repo_1',
      closedOnly: true,
    });
    const missing = await run(['outcomes', 'export', '--out', 'o.jsonl']);
    expect(missing).toMatchObject({
      code: FAILURE_EXIT_CODE,
      err: ['error: outcomes deps not used here'],
    });
  });

  it('calibration publish maps benchmark names to owner/name and reports each version', async () => {
    const publish = vi.fn((_file: unknown, o: { repoKey: (r: string) => string }) => {
      expect(o.repoKey('trpc')).toBe('trpc/trpc');
      expect(o.repoKey('acme/app')).toBe('acme/app');
      expect(() => o.repoKey('nope')).toThrow(/neither/);
      return Promise.resolve({
        inserted: ['pooled-1'],
        existing: ['repo-trpc-1'],
        activated: ['pooled-1', 'repo-trpc-1'],
        notActivated: ['repo-cal-1'],
      });
    });
    const files: Record<string, string> = {
      'w.json': '{"v":1}',
      'evaluation/repos.yaml': `repos:\n  - name: trpc\n    url: https://github.com/trpc/trpc\n    commit: ${'a'.repeat(40)}\n`,
    };
    const r = await run(['calibration', 'publish', '--in', 'w.json', '--activate'], {
      calibration: () =>
        Promise.resolve({
          publish,
          list: vi.fn(),
          activate: vi.fn(),
          readFile: (p: string) =>
            p in files ? Promise.resolve(files[p]!) : Promise.reject(new Error(`no ${p}`)),
        }),
    });
    expect(r).toMatchObject({
      code: 0,
      out: [
        'published pooled-1',
        'already published repo-trpc-1',
        'active pooled-1',
        'active repo-trpc-1',
        'not activated repo-cal-1 (not calibrated; --allow-uncalibrated to force)',
      ],
    });
    expect(publish).toHaveBeenCalledWith(
      { v: 1 },
      expect.objectContaining({ activate: true, allowUncalibrated: false }),
    );
  });

  it('calibration activate passes --allow-uncalibrated through', async () => {
    const activate = vi.fn(() => Promise.resolve());
    const deps = () =>
      Promise.resolve({ publish: vi.fn(), list: vi.fn(), activate, readFile: vi.fn() });
    expect(await run(['calibration', 'activate', 'pooled-1'], { calibration: deps })).toMatchObject(
      {
        code: 0,
        out: ['active pooled-1'],
      },
    );
    await run(['calibration', 'activate', 'pooled-2', '--allow-uncalibrated'], {
      calibration: deps,
    });
    expect(activate.mock.calls).toEqual([
      ['pooled-1', { allowUncalibrated: false }],
      ['pooled-2', { allowUncalibrated: true }],
    ]);
  });

  it('calibration list marks the active rows', async () => {
    const run1 = {
      version: 'pooled-1',
      scope: 'pooled' as const,
      repoKey: null,
      intercept: -1,
      terms: {} as never,
      ece: 0.031,
      calibrated: true,
      active: true,
      fitN: 10,
      heldOutN: 60,
      positives: 20,
      inputDigest: 'x',
      createdAt: '2026-12-18T00:00:00.000Z',
    };
    const r = await run(['calibration', 'list'], {
      calibration: () =>
        Promise.resolve({
          publish: vi.fn(),
          list: () => Promise.resolve([run1]),
          activate: vi.fn(),
          readFile: vi.fn(),
        }),
    });
    expect(r.out).toEqual([
      '*  pooled-1  pooled  ece 3.1 %  held-out 60  calibrated  2026-12-18T00:00:00.000Z',
    ]);
  });

  it('backtest requires a clone and a mined history file', async () => {
    const r = await run(['backtest', '--repo', 'x']);
    expect(r.code).toBe(FAILURE_EXIT_CODE);
    expect(r.err.join('\n')).toContain("required option '--clone <path>' not specified");
  });

  it('backtest reports a failure to load its dependencies with exit 1', async () => {
    const r = await run(['backtest', '--repo', 'x', '--clone', '/c', '--mined', 'm.json']);
    expect(r.code).toBe(FAILURE_EXIT_CODE);
    expect(r.err).toEqual(['error: backtest deps not used here']);
  });

  it('analyze prints the text report and the timings', async () => {
    const r = await run(['analyze', '--repo', '/r', '--base', 'main', '--head', 'feat']);
    expect(r.code).toBe(0);
    expect(r.deps.analyzeRepo).toHaveBeenCalledWith({
      repo: '/r',
      base: 'main',
      head: 'feat',
      maxDepth: 6,
      report: { repoFullName: 'local/repo', prNumber: 1 },
    });
    expect(r.out[0]).toContain('src/main.ts#main');
    expect(r.out[0]).toContain(
      'src/main.ts#main → src/util.ts#helper (call, SEMANTIC, src/main.ts:2)',
    );
    expect(r.out[0]).toContain('computed_call: 1');
    expect(r.err.join('\n')).toContain('timings: total 50 ms');
  });

  it('analyze --json prints the canonical report without timings, byte for byte reproducible', async () => {
    const a = await run(['analyze', '--repo', '/r', '--base', 'x', '--head', 'y', '--json']);
    const b = await run(['analyze', '--repo', '/r', '--base', 'x', '--head', 'y', '--json']);
    expect(a.out).toEqual(b.out);
    const parsed = JSON.parse(a.out[0]!) as Record<string, unknown>;
    expect(Object.keys(parsed)).toEqual(['baseSha', 'headSha', 'impact', 'prediction', 'stats']);
    expect(a.out[0]).not.toContain('Ms');
    expect(reportJson(result)).toBe(a.out[0]);
  });

  it('analyze forwards --install with a warning, and --no-scip', async () => {
    const r = await run([
      'analyze',
      '--repo',
      '/r',
      '--base',
      'x',
      '--head',
      'y',
      '--install',
      '--no-scip',
      '--max-depth',
      '3',
    ]);
    expect(r.deps.analyzeRepo).toHaveBeenCalledWith(
      expect.objectContaining({ install: true, scip: false, maxDepth: 3 }),
    );
    expect(r.err[0]).toMatch(/runs the repository package manager/);
  });

  it('analyze rejects a bad depth and reports failures without a stack', async () => {
    const bad = await run([
      'analyze',
      '--repo',
      '/r',
      '--base',
      'x',
      '--head',
      'y',
      '--max-depth',
      '9',
    ]);
    expect(bad.code).toBe(FAILURE_EXIT_CODE);
    expect(bad.err).toEqual(['error: --max-depth must be an integer from 1 to 6']);
    const failed = await run(['analyze', '--repo', '/r', '--base', 'x', '--head', 'y'], {
      analyzeRepo: () => Promise.reject(new Error('git rev-parse failed')),
    });
    expect(failed.code).toBe(FAILURE_EXIT_CODE);
    expect(failed.err).toEqual(['error: git rev-parse failed']);
  });

  it('analyze prints the risk, tests and gaps of the prediction report', async () => {
    const term = (name: string, contribution: number) => ({
      name,
      rawValue: 1,
      normalized: 0.5,
      contribution,
      explanation: `${name} says so`,
    });
    const ref = { symbol: 'src/util.ts#helper', file: 'src/util.ts', line: 1, url: 'https://x/y' };
    const withReport = {
      ...result,
      report: {
        inputHash: `sha256:${'0'.repeat(64)}`,
        graph: {
          predictionId: 'pred_0000000000',
          nodes: [],
          edges: [],
          totalNodes: 0,
          truncated: false,
        },
        report: {
          risk: {
            score: 42,
            band: 'medium',
            calibrated: false,
            weightsVersion: 'v0-handset',
            terms: [term('fan_in', 30), term('size', 12)],
          },
          tests: {
            selected: [{ testId: 't.test.ts', file: 't.test.ts', name: null, via: 'static' }],
            selectedCount: 1,
            totalTestFiles: 3,
            command: 'pnpm vitest run t.test.ts',
            runner: 'vitest',
            estMinutesSaved: null,
            narrowedFrom: 'turborepo',
          },
          testGaps: [{ ref, kind: 'function' }],
          items: [{ rank: 1, depth: 0, source: 'STATIC', ref }],
          itemsTotal: 4,
          warnings: [{ code: 'low_history', message: 'No history was supplied' }],
          inputHash: `sha256:${'0'.repeat(64)}`,
        },
      },
    } as unknown as AnalyzeRepoResult;
    const r = await run(['analyze', '--repo', '/r', '--base', 'x', '--head', 'y'], {
      analyzeRepo: () => Promise.resolve(withReport),
    });
    const text = r.out[0]!;
    expect(text).toContain('Risk 42/100 (medium, weights v0-handset, uncalibrated)');
    expect(text).toContain(' 30  fan_in         fan_in says so');
    expect(text).toContain('Tests (1 of 3 test files, runner vitest, narrowed by turborepo)');
    expect(text).toContain('  pnpm vitest run t.test.ts');
    expect(text).toContain('Test gaps: 1');
    expect(text).toContain('Top items (1 of 4)');
    expect(text).toContain('warning (low_history): No history was supplied');
    expect(r.err.join('\n')).toContain('report 5 ms');
    const none = await run(['analyze', '--repo', '/r', '--base', 'x', '--head', 'y'], {
      analyzeRepo: () =>
        Promise.resolve({
          ...withReport,
          report: {
            ...withReport.report!,
            report: {
              ...withReport.report!.report,
              risk: { ...withReport.report!.report.risk, calibrated: true },
              tests: { ...withReport.report!.report.tests, command: '', narrowedFrom: null },
            },
          },
        }),
    });
    expect(none.out[0]).toContain('(no command)');
    expect(none.out[0]).toContain('weights v0-handset)');
  });

  it('analyze --history reads mined history strictly before the base, and checks its flags', async () => {
    const historyView = vi.fn();
    const commit = (n: string, seq: number, at: number, counted: string[]) => ({
      sha: n.repeat(40),
      seq,
      committedAt: at,
      prNumber: null,
      counted,
      renames: [],
    });
    const mined = {
      format: 'ahal-history/1',
      head: 'c'.repeat(40),
      commits: [
        commit('a', 0, 1000, ['src/a.ts', 'src/b.ts']),
        commit('b', 1, 1234, ['src/a.ts', 'src/c.ts']),
        commit('c', 2, 1300, ['src/a.ts', 'src/d.ts']),
      ],
      links: [],
    };
    const history = () =>
      Promise.resolve({
        readFile: () => Promise.resolve(JSON.stringify(mined)),
        historyView,
      } as unknown as HistoryDeps);
    let got: unknown = 'not called';
    const analyzeRepo = vi.fn(async (o: AnalyzeRepoOptions) => {
      got = await o.report!.history!({ baseSha: 'b'.repeat(40), changedFiles: ['src/a.ts'] });
      return result;
    });
    const r = await run(
      [
        'analyze',
        '--repo',
        '/r',
        '--base',
        'x',
        '--head',
        'y',
        '--history',
        'm.json',
        '--pr',
        '7',
        '--repo-name',
        'acme/shop',
      ],
      { analyzeRepo, history },
    );
    expect(r.code).toBe(0);
    // Only commit a predates base b: b itself and the later c are not read.
    expect(got).toEqual({
      history: {
        missingPartners: [],
        files: [{ file: 'src/a.ts', commits: 1, bugInducing: 0 }],
        partners: [{ file: 'src/a.ts', partner: 'src/b.ts', support: 1, confidence: 1 }],
      },
      commitCount: 1,
    });
    expect(historyView).not.toHaveBeenCalled();
    expect(analyzeRepo).toHaveBeenCalledWith(
      expect.objectContaining({
        report: expect.objectContaining({ repoFullName: 'acme/shop', prNumber: 7 }),
      }),
    );

    const missing = await run(
      ['analyze', '--repo', '/r', '--base', 'x', '--head', 'y', '--history', 'm.json'],
      {
        history,
        analyzeRepo: async (o) => {
          await o.report!.history!({ baseSha: 'f'.repeat(40), changedFiles: [] });
          return result;
        },
      },
    );
    expect(missing.err[0]).toMatch(/is not in m\.json: mine history up to it first/);

    const pr = await run(['analyze', '--repo', '/r', '--base', 'x', '--head', 'y', '--pr', '0']);
    expect(pr.err).toEqual(['error: --pr must be a positive integer']);
    const name = await run([
      'analyze',
      '--repo',
      '/r',
      '--base',
      'x',
      '--head',
      'y',
      '--repo-name',
      'nope',
    ]);
    expect(name.err).toEqual(['error: --repo-name must look like owner/name']);
  });

  it('analyze requires --repo, --base and --head', async () => {
    const r = await run(['analyze', '--repo', '/r']);
    expect(r.code).not.toBe(0);
    expect(r.deps.analyzeRepo).not.toHaveBeenCalled();
  });

  it('index prints a summary and writes the snapshot when asked', async () => {
    const r = await run(['index', '--repo', '/r', '--commit', 'HEAD', '--out', '/tmp/s.json']);
    expect(r.code).toBe(0);
    expect(r.out[0]).toContain('5 symbols');
    expect(r.out[0]).toContain('type-aware: yes');
    expect(r.deps.writeFile).toHaveBeenCalledWith(
      '/tmp/s.json',
      `{"commitSha":"${'c'.repeat(40)}","edges":[],"symbols":[]}`,
    );
  });

  it('index reports failures with exit code 1', async () => {
    const r = await run(['index', '--repo', '/r', '--commit', 'nope'], {
      indexCommit: () => Promise.reject(new Error('bad revision')),
    });
    expect(r.code).toBe(FAILURE_EXIT_CODE);
    expect(r.err).toEqual(['error: bad revision']);
  });
});

describe('report rendering', () => {
  it('text lists changed, affected with evidence and the unresolved frontier', () => {
    const text = reportText(result);
    expect(text).toContain('1 changed symbol(s), 1 affected (max depth 1/6)');
    expect(text).toContain('src/util.ts#helper  [function]  src/util.ts:1  (modified, public)');
    expect(text).toContain('d1  src/main.ts#main');
    expect(text).toContain('computed_call  src/main.ts:3  in src/main.ts#main');
  });

  it('renders (none) when nothing changed', () => {
    const empty = {
      ...result,
      impact: { ...result.impact, changed: [], affected: [] },
    } satisfies AnalyzeRepoResult;
    const text = reportText(empty);
    expect(text.match(/\(none\)/g)).toHaveLength(2);
  });

  it('timings text names every stage', () => {
    expect(timingsText(result.timings)).toMatch(/base index: .*head refresh: /s);
  });

  it('dlq list/retry/drop call the ops deps and close them', async () => {
    const close = vi.fn(() => Promise.resolve());
    const ops = {
      listDeadLetters: vi.fn(() =>
        Promise.resolve([
          {
            id: 'analyze-pr.j.5',
            queue: 'analyze-pr',
            jobId: 'j',
            reason: 'exhausted',
            attemptsMade: 5,
            failedAt: '2026-01-01T00:00:00.000Z',
            error: 'boom',
          },
        ]),
      ),
      retryDeadLetter: vi.fn(() => Promise.resolve('j.retry1')),
      dropDeadLetter: vi.fn(() => Promise.resolve(false)),
      deleteInstallationData: vi.fn(),
      reprocess: vi.fn(),
      close,
    };
    const list = await run(['dlq', 'list', '--limit', '5'], { ops: () => Promise.resolve(ops) });
    expect(ops.listDeadLetters).toHaveBeenCalledWith(5);
    expect(list.out).toEqual([
      'analyze-pr.j.5\tanalyze-pr\tj\texhausted\tattempts=5\t2026-01-01T00:00:00.000Z\tboom',
    ]);
    const retry = await run(['dlq', 'retry', 'analyze-pr.j.5'], {
      ops: () => Promise.resolve(ops),
    });
    expect(retry.out).toEqual(['re-enqueued as j.retry1']);
    const drop = await run(['dlq', 'drop', 'x'], { ops: () => Promise.resolve(ops) });
    expect(drop).toMatchObject({ code: 1, err: ['error: no dead letter x'] });
    expect(close).toHaveBeenCalledTimes(3);
    const bad = await run(['dlq', 'list', '--limit', '0'], { ops: () => Promise.resolve(ops) });
    expect(bad.err).toEqual(['error: --limit must be a positive integer']);
  });

  it('data delete needs --confirm and prints the tombstone', async () => {
    const tombstone = {
      installationId: 'inst_X',
      githubInstallationId: 7,
      deletedAt: '2026-01-01T00:00:00.000Z',
      purgedAt: '2026-01-31T00:00:00.000Z',
      counts: { predictions: 2 },
      repoIds: ['repo_01'],
    };
    const deleteInstallationData = vi.fn(() => Promise.resolve(tombstone));
    const ops = {
      listDeadLetters: vi.fn(),
      retryDeadLetter: vi.fn(),
      dropDeadLetter: vi.fn(),
      deleteInstallationData,
      reprocess: vi.fn(),
      close: vi.fn(() => Promise.resolve()),
    };
    const deps = { ops: () => Promise.resolve(ops) };
    const refused = await run(['data', 'delete', '--installation', 'inst_X'], deps);
    expect(refused).toMatchObject({
      code: 1,
      err: ['error: refusing without --confirm: deletion cannot be undone'],
    });
    expect(deleteInstallationData).not.toHaveBeenCalled();
    const done = await run(
      ['data', 'delete', '--installation', '7', '--confirm', '--even-if-installed'],
      deps,
    );
    expect(deleteInstallationData).toHaveBeenCalledWith('7', { evenIfInstalled: true });
    expect(JSON.parse(done.out.join('\n'))).toEqual(tombstone);
    expect(JSON.parse(done.err[0]!)).toMatchObject({
      event: 'deletion_confirmation',
      installationId: 'inst_X',
      counts: { predictions: 2 },
    });
  });

  it('reprocess validates its SHAs and enqueues', async () => {
    const reprocess = vi.fn(() =>
      Promise.resolve({
        jobId: 'repo_1.3.abc.reprocess1',
        headSha: 'b'.repeat(40),
        baseRef: 'main',
      }),
    );
    const ops = {
      listDeadLetters: vi.fn(),
      retryDeadLetter: vi.fn(),
      dropDeadLetter: vi.fn(),
      deleteInstallationData: vi.fn(),
      reprocess,
      close: vi.fn(() => Promise.resolve()),
    };
    const deps = { ops: () => Promise.resolve(ops) };
    const args = ['reprocess', '--installation', 'inst_X', '--repo', 'o/r', '--pr', '3'];
    const bad = await run([...args, '--base', 'main'], deps);
    expect(bad.err).toEqual(['error: --base must be a full 40-character commit SHA']);
    const ok = await run([...args, '--base', 'a'.repeat(40)], deps);
    expect(reprocess).toHaveBeenCalledWith({
      installation: 'inst_X',
      repo: 'o/r',
      pr: 3,
      baseSha: 'a'.repeat(40),
    });
    expect(ok.out).toEqual([
      `enqueued repo_1.3.abc.reprocess1 (head ${'b'.repeat(40)}, base branch main)`,
    ]);
  });
});
