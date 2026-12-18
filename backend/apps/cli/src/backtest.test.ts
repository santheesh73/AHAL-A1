import { readFileSync } from 'node:fs';

import { describe, expect, it, vi } from 'vitest';

import type { BugLink, HistoryCommit } from '@ahal/history';
import type { AnalyzeRepoOptions, AnalyzeRepoResult } from '@ahal/indexer';

import {
  changedCodeFiles,
  fullNameOf,
  parseReposYaml,
  runBacktest,
  runCalibrationDataset,
  type BacktestDeps,
  type BacktestFlags,
  type MutationRunner,
} from './backtest.js';

const sha = (n: number) => n.toString(16).padStart(40, '0');
const DAY = 86_400;
const commit = (seq: number, counted: string[]): HistoryCommit => ({
  sha: sha(seq + 1),
  seq,
  committedAt: 1_700_000_000 + seq * 10 * DAY,
  prNumber: seq,
  counted,
  renames: [],
});
const link = (fix: HistoryCommit, inducing: HistoryCommit): BugLink => ({
  fixSha: fix.sha,
  inducingSha: inducing.sha,
  method: 'szz',
  confidence: 'low',
  files: [...inducing.counted],
  knownAt: fix.committedAt,
  issueNumbers: [],
});

// 40 commits 10 days apart: the evaluation window is seq 28..33 (seq ≥ 70 % position, ≥ 60 days before the pin).
const commits = Array.from({ length: 40 }, (_, seq) =>
  commit(seq, [`src/m${seq % 5}.ts`, `src/m${(seq + 1) % 5}.ts`]),
);
commits[36] = commit(36, ['src/m1.ts', 'src/fix.ts']);
commits[37] = commit(37, ['src/m3.ts', 'src/other.ts']);
const links = [link(commits[36], commits[29]!), link(commits[37], commits[31]!)];
const PIN = commits[39]!.sha;
const minedFile = JSON.stringify({ format: 'ahal-history/1', head: PIN, commits, links });
const reposYaml = `repos:\n  - name: demo # comment\n    url: https://github.com/acme/demo\n    commit: ${PIN} # main\n    reason: >-\n      folded text: not parsed\n`;
const DRAFT = '# Preregistration\n\n> **Status: DRAFT**\n';
const FROZEN = '# Preregistration\n\n> **Status: FROZEN** (2026-12-05)\n';

function fakeResult(o: AnalyzeRepoOptions, changed: readonly string[]): AnalyzeRepoResult {
  return {
    baseSha: o.base,
    headSha: o.head,
    diff: changed.map((path) => ({
      path,
      oldPath: path,
      status: 'modified',
      binary: false,
      similarity: null,
      added: [[1, 3]],
      removed: [[2, 2]],
      boundaries: [],
    })),
    impact: { affected: [{ symbolId: 'src/dep.ts#f', file: 'src/dep.ts', depth: 1 }] },
    report: {
      inputHash: `sha256:${o.head.slice(0, 8)}`,
      graph: {
        nodes: [...changed, 'src/dep.ts'].map((file) => ({ ref: { file } })),
      },
      report: { tests: { selected: [{ file: 'test/a.test.ts' }, { file: 'test/a.test.ts' }] } },
    },
    baseFiles: ['src/m0.ts', 'src/m1.ts', 'src/dep.ts', 'README.md'],
    headSnapshot: { commitSha: o.head, symbols: [], edges: [] },
  } as unknown as AnalyzeRepoResult;
}

function setup(files: Record<string, string>, over: Partial<BacktestDeps> = {}) {
  const written = new Map<string, string>();
  const historyCalls: string[] = [];
  let t = 0;
  const deps: BacktestDeps = {
    analyzeRepo: vi.fn(async (o: AnalyzeRepoOptions) => {
      const head = commits.find((c) => c.sha === o.head)!;
      const h = await o.report!.history!({ baseSha: o.base, changedFiles: head.counted });
      historyCalls.push(`${o.base.slice(-2)}:${h?.commitCount}`);
      return fakeResult(o, head.counted);
    }),
    readFile: (p) =>
      files[p] === undefined ? Promise.reject(new Error(`ENOENT ${p}`)) : Promise.resolve(files[p]),
    readOptional: (p) => Promise.resolve(files[p] ?? null),
    writeFile: (p, d) => {
      written.set(p, d);
      return Promise.resolve();
    },
    mkdir: () => Promise.resolve(),
    mutation: () => Promise.reject(new Error('no mutation in this test')),
    store: vi.fn(() => Promise.resolve('row')),
    now: () => new Date('2026-12-05T12:00:00Z'),
    clock: () => (t += 1000),
    ...over,
  };
  return { deps, written, historyCalls };
}

const baseFiles = {
  'ev/repos.yaml': reposYaml,
  'ev/preregistration.md': DRAFT,
  'm.json': minedFile,
};
const flags: BacktestFlags = {
  repo: 'demo',
  clone: '/clone',
  mined: 'm.json',
  evaluation: 'ev',
  prs: '100',
  mutation: '0',
  scip: false,
};

describe('repos.yaml and small helpers', () => {
  it('parses the checked-in repos.yaml', () => {
    const text = readFileSync(
      new URL('../../../../evaluation/repos.yaml', import.meta.url),
      'utf8',
    );
    expect(parseReposYaml(text).map((r) => r.name)).toEqual(['trpc', 'tanstack-query', 'cal-com']);
    expect(parseReposYaml(reposYaml)).toEqual([
      { name: 'demo', url: 'https://github.com/acme/demo', commit: PIN },
    ]);
    expect(() => parseReposYaml('repos:\n  - name: x\n    commit: abc\n')).toThrow(/entry 1/);
  });

  it('derives owner/name and changed code files', () => {
    expect(fullNameOf('https://github.com/TanStack/query')).toBe('TanStack/query');
    expect(fullNameOf('https://github.com/calcom/cal.com.git')).toBe('calcom/cal.com');
    expect(fullNameOf('/local/path')).toBe('local/repo');
    const diff = [
      {
        path: 'a.ts',
        oldPath: 'a.ts',
        status: 'modified',
        binary: false,
        added: [[1, 4]],
        removed: [[2, 3]],
      },
      {
        path: 'b.ts',
        oldPath: 'gone.ts',
        status: 'deleted',
        binary: false,
        added: [],
        removed: [[1, 9]],
      },
      {
        path: 'c.md',
        oldPath: 'c.md',
        status: 'modified',
        binary: false,
        added: [[1, 1]],
        removed: [],
      },
      {
        path: 'd.d.ts',
        oldPath: 'd.d.ts',
        status: 'added',
        binary: false,
        added: [[1, 1]],
        removed: [],
      },
    ] as unknown as AnalyzeRepoResult['diff'];
    expect(changedCodeFiles(diff)).toEqual([
      { path: 'a.ts', lines: 6 },
      { path: 'gone.ts', lines: 9 },
    ]);
  });
});

describe('runBacktest', () => {
  it('replays the labelled evaluation PRs with history before each base and writes the report files', async () => {
    const { deps, written, historyCalls } = setup(baseFiles);
    const log: string[] = [];
    const { run, dir } = await runBacktest(flags, deps, (l) => log.push(l));

    expect(run.meta.sample).toEqual({ eligible: 6, labelled: 2, sampled: 2 });
    expect(run.prs.map((p) => p.seq).sort()).toEqual([29, 31]);
    expect(run.prs.every((p) => p.status === 'ok')).toBe(true);
    // History is read as of the base: commits strictly before it (base seq 28 → 28 commits, seq 30 → 30).
    expect(historyCalls.sort()).toEqual(['1d:28', '1f:30']);
    expect(deps.analyzeRepo).toHaveBeenCalledWith(
      expect.objectContaining({
        repo: '/clone',
        base: commits[28]!.sha,
        head: commits[29]!.sha,
        scip: false,
      }),
    );
    const pr29 = run.prs.find((p) => p.seq === 29)!;
    expect(pr29.labels.t2).toEqual(['src/fix.ts', 'src/m1.ts']);
    expect(pr29.selectedTests).toEqual(['test/a.test.ts']);
    expect(pr29.rankings!.ahal).toEqual(['src/m4.ts', 'src/m0.ts', 'src/dep.ts']);
    expect(pr29.rankings!.static).toContain('src/dep.ts');

    expect(dir).toBe(`ev/reports/demo-exploratory-${run.runId}`);
    expect([...written.keys()].map((k) => k.slice(dir.length + 1)).sort()).toEqual([
      'accuracy.json',
      'prs.csv',
      'prs.json',
      'report.md',
      'timings.json',
    ]);
    expect(written.get(`${dir}/report.md`)).toContain('**Exploratory run.**');
    expect(JSON.parse(written.get(`${dir}/accuracy.json`)!)).toMatchObject({
      runId: run.runId,
      status: 'completed',
      prCount: 2,
      completedAt: '2026-12-05T12:00:00.000Z',
      labelTiers: ['T2', 'T3'],
      testSelection: null,
    });
    expect(log[0]).toContain(
      '6 PRs in the evaluation window, 2 labelled, replaying 2 (exploratory',
    );
    expect(deps.store).not.toHaveBeenCalled();
  });

  it('is deterministic: two runs write identical prs.json and accuracy.json', async () => {
    const a = setup(baseFiles);
    const b = setup(baseFiles);
    const ra = await runBacktest(flags, a.deps, () => undefined);
    const rb = await runBacktest(flags, b.deps, () => undefined);
    expect(ra.run.runId).toBe(rb.run.runId);
    for (const f of ['prs.json', 'accuracy.json', 'prs.csv', 'report.md'])
      expect(a.written.get(`${ra.dir}/${f}`)).toBe(b.written.get(`${rb.dir}/${f}`));
  });

  it('samples the fit window with --split fit and labels the run as a diagnostic', async () => {
    const { deps, written } = setup(baseFiles);
    const { run, dir } = await runBacktest({ ...flags, split: 'fit' }, deps, () => undefined);
    expect(run.meta.config.split).toBe('fit');
    expect(run.prs.every((p) => p.seq < 28)).toBe(true);
    expect(dir).toBe(`ev/reports/demo-exploratory-fit-${run.runId}`);
    expect(written.get(`${dir}/report.md`)).toContain('**Fit-window diagnostic.**');
    await expect(
      runBacktest(
        { ...flags, split: 'fit', official: true },
        setup(baseFiles).deps,
        () => undefined,
      ),
    ).rejects.toThrow(/official run uses the evaluation split/);
    await expect(
      runBacktest({ ...flags, split: 'dev' }, setup(baseFiles).deps, () => undefined),
    ).rejects.toThrow(/--split must be/);
  });

  it('records a failed replay per PR instead of stopping', async () => {
    const { deps } = setup(baseFiles, {
      analyzeRepo: (o) =>
        o.head === commits[31]!.sha
          ? Promise.reject(new Error('index failed'))
          : Promise.resolve(fakeResult(o, ['src/m4.ts'])),
    });
    const { run } = await runBacktest(flags, deps, () => undefined);
    expect(run.summary).toMatchObject({ scored: 1, failed: 1 });
    expect(run.prs.find((p) => p.seq === 31)).toMatchObject({
      status: 'failed',
      error: 'index failed',
      rankings: null,
    });
  });

  it('refuses an official run until the preregistration is frozen and hash-locked', async () => {
    const official = { ...flags, official: true };
    await expect(runBacktest(official, setup(baseFiles).deps, () => undefined)).rejects.toThrow(
      /official run refused: preregistration.md is not marked FROZEN/,
    );
    const frozen = { ...baseFiles, 'ev/preregistration.md': FROZEN };
    await expect(runBacktest(official, setup(frozen).deps, () => undefined)).rejects.toThrow(
      /preregistration.sha256 is missing/,
    );
    const { createHash } = await import('node:crypto');
    const lock = `sha256:${createHash('sha256').update(FROZEN).digest('hex')}\n`;
    const { deps } = setup({ ...frozen, 'ev/preregistration.sha256': lock });
    const { run, dir } = await runBacktest({ ...official, store: true }, deps, () => undefined);
    expect(run.meta.official).toBe(true);
    expect(dir).toBe(`ev/reports/demo-official-${run.runId}`);
    expect(deps.store).toHaveBeenCalledTimes(1);
  });

  it('checks the repo name, the mined file and the pin', async () => {
    await expect(
      runBacktest({ ...flags, repo: 'nope' }, setup(baseFiles).deps, () => undefined),
    ).rejects.toThrow(/unknown repo nope \(repos.yaml has demo\)/);
    const stale = {
      ...baseFiles,
      'm.json': JSON.stringify({ format: 'ahal-history/1', head: sha(5), commits, links }),
    };
    await expect(runBacktest(flags, setup(stale).deps, () => undefined)).rejects.toThrow(
      /mine with --head/,
    );
    const junk = { ...baseFiles, 'm.json': '{}' };
    await expect(runBacktest(flags, setup(junk).deps, () => undefined)).rejects.toThrow(
      /not a history backfill file/,
    );
    await expect(
      runBacktest({ ...flags, prs: '0' }, setup(baseFiles).deps, () => undefined),
    ).rejects.toThrow(/--prs must be an integer ≥ 1/);
  });

  it('runs T1 on the first --mutation replayed PRs and records a runner crash as a failed outcome', async () => {
    const ok: Awaited<ReturnType<MutationRunner>> = {
      status: 'ok',
      error: null,
      mutants: { total: 3, killed: 2, survived: 1, noCoverage: 0, timeout: 0, other: 0 },
      killingTests: ['test/a.test.ts', 'test/b.test.ts'],
      structural: ['src/m1.ts'],
      durations: { 'test/a.test.ts': 100, 'test/b.test.ts': 300 },
      wallMs: 5,
    };
    const runner = vi
      .fn<MutationRunner>()
      .mockResolvedValueOnce(ok)
      .mockRejectedValueOnce(new Error('timeout'));
    const { deps, written } = setup(baseFiles, { mutation: () => Promise.resolve(runner) });
    const { run, dir } = await runBacktest({ ...flags, mutation: '2' }, deps, () => undefined);
    expect(runner).toHaveBeenCalledTimes(2);
    const t1 = run.prs.map((p) => p.t1?.status);
    expect(t1).toEqual(['ok', 'failed']);
    expect(run.summary.testSelection).toMatchObject({ recall: 0.5 });
    const accuracy = JSON.parse(written.get(`${dir}/accuracy.json`)!) as { labelTiers: string[] };
    expect(accuracy.labelTiers).toEqual(['T1', 'T2', 'T3']);
    expect(JSON.parse(written.get(`${dir}/timings.json`)!)).toMatchObject({
      perPr: { [run.prs[0]!.sha]: { mutationMs: 1000 } },
    });
  });
});

describe('runCalibrationDataset (B10)', () => {
  const withRisk = (o: AnalyzeRepoOptions): AnalyzeRepoResult => {
    const r = fakeResult(o, ['src/m4.ts']);
    (r.report!.report as unknown as Record<string, unknown>).risk = {
      score: 42,
      weightsVersion: 'v0-handset',
      terms: [
        { name: 'size', normalized: 0.25 },
        { name: 'fan_in', normalized: 0.5 },
      ],
    };
    return r;
  };

  it('writes one row per replayed PR from both windows, failures only in the meta file', async () => {
    const { deps, written } = setup(baseFiles, {
      analyzeRepo: (o) =>
        o.head === commits[3]!.sha
          ? Promise.reject(new Error('index failed'))
          : Promise.resolve(withRisk(o)),
    });
    const out = await runCalibrationDataset(
      { ...flags, prs: '30', out: 'out' },
      deps,
      () => undefined,
    );
    const lines = written.get('out/demo.rows.jsonl')!.trimEnd().split('\n');
    const rows = lines.map((l) => JSON.parse(l) as { split: string; label: number; sha: string });
    const meta = JSON.parse(written.get('out/demo.meta.json')!) as {
      eligible: { fit: number; evaluation: number };
      sizes: { fit: number; evaluation: number };
      failures: { sha: string }[];
      rows: number;
      positives: number;
    };
    // A window smaller than its share gives all of its PRs.
    expect(rows.length + meta.failures.length).toBe(
      Math.min(meta.sizes.fit, meta.eligible.fit) +
        Math.min(meta.sizes.evaluation, meta.eligible.evaluation),
    );
    expect(out.rows).toHaveLength(rows.length);
    expect(new Set(rows.map((r) => r.split))).toEqual(new Set(['fit', 'evaluation']));
    // PR 29 and 31 were fixed later: whichever were sampled are positive.
    const positives = rows.filter((r) => r.label === 1).map((r) => r.sha);
    expect(positives.every((s) => [commits[29]!.sha, commits[31]!.sha].includes(s))).toBe(true);
    expect(meta.positives).toBe(positives.length);
    if (meta.failures.length) expect(meta.failures[0]!.sha).toBe(commits[3]!.sha);
    expect(rows.some((r) => r.sha === commits[3]!.sha)).toBe(false);
  });

  it('refuses flags that belong to the benchmark run', async () => {
    const { deps } = setup(baseFiles);
    await expect(
      runCalibrationDataset({ ...flags, official: true }, deps, () => undefined),
    ).rejects.toThrow(/--calibration takes neither/);
  });
});
