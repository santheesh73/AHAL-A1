import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { BacktestSchema } from '@ahal/contracts';

import {
  assembleRun,
  assertOfficialAllowed,
  changedFirst,
  cochangeRanking,
  dirDistance,
  directoryRanking,
  fnv32,
  historyAtBase,
  historyInputOf,
  isCodeFile,
  labelsFor,
  METHODS,
  OfficialRunRefused,
  preregistrationStatus,
  rankAll,
  renderCsv,
  renderMarkdown,
  samplePrs,
  scorePr,
  scoreRanking,
  sha256,
  splitWindows,
  stableJson,
  staticRanking,
  stopRule,
  summarise,
  testSelectionSummary,
  toBacktest,
  whereAhalLoses,
  type MinedData,
  type PrOutcome,
  type PrSignals,
  type RunMeta,
} from '../index.js';
import { commit, link, mined, sha } from './helpers.js';

describe('util', () => {
  it('recognises code files and hashes deterministically', () => {
    expect(['a.ts', 'b.tsx', 'c.mjs', 'd.cjs', 'e.jsx', 'f.mts'].every(isCodeFile)).toBe(true);
    expect(['x.d.ts', 'y.json', 'README.md', 'z.d.mts'].some(isCodeFile)).toBe(false);
    expect(fnv32('abc')).toBe(fnv32('abc'));
    expect(fnv32('abc')).not.toBe(fnv32('abd'));
  });
});

// A line of 20 commits: PR at seq 15 changes src/a.ts; a later fix (seq 17) touches src/a.ts and src/b.ts.
const line = Array.from({ length: 20 }, (_, i) =>
  commit(i, i === 15 ? ['src/a.ts', 'docs/x.md'] : i % 3 === 0 ? [] : [`src/f${i}.ts`]),
);
line[17] = commit(17, ['src/a.ts', 'src/b.ts', 'package.json']);
line[18] = commit(18, ['src/a.ts']);
line[16] = commit(16, []); // excluded commit (mass / bot): no counted files
const data = mined(line, [
  link(line[17], line[15]!),
  link(line[18], line[15]!, 'revert'),
  link(line[16], line[15]!, 'szz'), // a fix with no counted files adds nothing
  link(line[2]!, line[15]!), // a "fix" before the PR: ignored
]);

describe('sample and labels', () => {
  it('splits by position, keeps code-changing PRs and honours label maturity', () => {
    const w = splitWindows(data, { fitShare: 0.7, maturityDays: 2 });
    expect(w.evalStartSeq).toBe(14);
    expect(w.pin.sha).toBe(sha(20));
    // 16 changes no counted file; 18 and 19 are within 2 days of the pin.
    expect(w.evaluation.map((p) => p.seq)).toEqual([14, 15, 17]);
    expect(w.fit.map((p) => p.seq)).toEqual([1, 2, 4, 5, 7, 8, 10, 11, 13]);
    expect(w.evaluation[1]).toMatchObject({ baseSha: sha(15), files: ['src/a.ts', 'docs/x.md'] });
  });

  it('labels from later fixes only (T2 szz, T3 revert ≤ 14 days)', () => {
    const l = labelsFor(data, line[15]!);
    expect(l.t2).toEqual(['src/a.ts', 'src/b.ts']);
    expect(l.t3).toEqual(['src/a.ts']);
    expect(l.all).toEqual(['src/a.ts', 'src/b.ts']);
    expect(l.fixes.map((f) => [f.sha, f.method])).toEqual([
      [sha(17), 'szz'],
      [sha(18), 'szz'],
      [sha(19), 'revert'],
    ]);
    const late = mined(line, [{ ...link(line[19]!, line[15]!, 'hotfix') }]);
    expect(labelsFor(late, line[15]!).t3).toEqual(['src/f19.ts']); // 4 days later: the hotfix's own files
    const farLine = line.map((c) =>
      c.seq === 19 ? { ...c, committedAt: c.committedAt + 30 * 86_400 } : c,
    );
    expect(
      labelsFor(mined(farLine, [link(farLine[19]!, farLine[15]!, 'hotfix')]), farLine[15]!).all,
    ).toEqual([]);
  });

  it('samples labelled PRs in FNV order and rejects bad input', () => {
    const w = splitWindows(data, { fitShare: 0.5, maturityDays: 0 });
    const s = samplePrs(data, w.evaluation, 5);
    expect(s.prs.map((p) => p.seq)).toEqual([15]);
    expect(s.eligible).toBe(w.evaluation.length);
    expect(s.labelled).toBe(1);
    expect(() => samplePrs(data, w.evaluation, 0)).toThrow(RangeError);
    expect(() => splitWindows(data, { fitShare: 1, maturityDays: 0 })).toThrow(RangeError);
    expect(() => splitWindows({ ...data, head: sha(3) })).toThrow(/head/);
    expect(() => splitWindows({ ...data, commits: [] })).toThrow(/no mined/);
  });
});

describe('history as of the base', () => {
  // a.ts and b.ts change together three times, a.ts and c.ts once; b.ts was renamed from old/b.ts.
  const hist = [
    commit(0, ['src/a.ts', 'old/b.ts']),
    commit(1, ['src/a.ts', 'old/b.ts', 'src/c.ts']),
    commit(2, ['src/b.ts'], { renames: [['old/b.ts', 'src/b.ts']] }),
    commit(3, ['src/a.ts', 'src/b.ts']),
    commit(4, ['src/z.ts']),
    commit(5, ['src/a.ts']), // the PR
  ];
  const m = mined(hist);
  const pr = { seq: 5, baseSha: hist[4]!.sha, baseCommittedAt: hist[4]!.committedAt };

  it('reads strictly before the base, follows renames and ranks partners', () => {
    const h = historyAtBase(m, pr, ['src/a.ts']);
    expect(h.asOf).toEqual({ sha: hist[4]!.sha, timestamp: hist[4]!.committedAt });
    expect(h.view.commitCount).toBe(4); // the base itself is not "before" the base
    const partners = h.pairs.map((p) => [p.to, p.support]);
    expect(partners).toEqual([
      ['src/b.ts', 3],
      ['src/c.ts', 1],
    ]);
    expect(cochangeRanking([{ path: 'src/a.ts', lines: 1 }], h.pairs)).toEqual([
      'src/a.ts',
      'src/b.ts',
      'src/c.ts',
    ]);
    expect(historyInputOf(h, ['src/a.ts']).files.map((f) => f.file)).toEqual(['src/a.ts']);
  });

  it('property: commits and links after the base never change the history read or the rankings', () => {
    const signals = (h: ReturnType<typeof historyAtBase>): PrSignals => ({
      changed: [{ path: 'src/a.ts', lines: 3 }],
      baseFiles: ['src/a.ts', 'src/b.ts', 'src/c.ts', 'lib/d.ts'],
      affected: [],
      ahal: h.view.missingPartners.map((p) => p.partner),
      cochange: h.pairs,
    });
    const reference = historyAtBase(m, pr, ['src/a.ts']);
    const files = fc.subarray(['src/a.ts', 'src/b.ts', 'src/c.ts', 'src/z.ts', 'x/y.ts'], {
      minLength: 1,
    });
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            files,
            // Clock skew: a later commit may carry an earlier time than the base.
            dt: fc.integer({ min: -10 * 86_400, max: 30 * 86_400 }),
            inducing: fc.integer({ min: 0, max: 5 }),
            method: fc.constantFrom('szz' as const, 'revert' as const, 'hotfix' as const),
          }),
          { minLength: 1, maxLength: 8 },
        ),
        (future) => {
          const extra = future.map((f, i) =>
            commit(6 + i, f.files, { committedAt: hist[5]!.committedAt + f.dt }),
          );
          const all = [...hist, ...extra];
          const grown: MinedData = mined(
            all,
            extra.map((c, i) => link(c, all[future[i]!.inducing]!, future[i]!.method)),
          );
          const h = historyAtBase(grown, pr, ['src/a.ts']);
          expect(stableJson(h)).toBe(stableJson(reference));
          expect(rankAll(signals(h))).toEqual(rankAll(signals(reference)));
        },
      ),
      { numRuns: 200 },
    );
  });
});

describe('baselines', () => {
  const changed = [
    { path: 'src/x/a.ts', lines: 2 },
    { path: 'src/y/b.ts', lines: 9 },
    { path: 'README.md', lines: 50 },
  ];
  it('ranks changed files by size and directories by tree distance', () => {
    expect(changedFirst(changed)).toEqual(['README.md', 'src/y/b.ts', 'src/x/a.ts']);
    expect(dirDistance('src/x/a.ts', 'src/x/c.ts')).toBe(0);
    expect(dirDistance('src/x/a.ts', 'src/c.ts')).toBe(1);
    expect(dirDistance('src/x/a.ts', 'lib/q/c.ts')).toBe(4);
    expect(
      directoryRanking(changed, [
        'lib/q/c.ts',
        'src/c.ts',
        'src/x/c.ts',
        'src/x/a.ts',
        'src/x/d.json',
      ]),
    ).toEqual(['src/y/b.ts', 'src/x/a.ts', 'src/x/c.ts', 'src/c.ts', 'lib/q/c.ts']);
  });

  it('static follows depth then symbol; every list is distinct code files capped at 100', () => {
    expect(
      staticRanking(changed, [
        { symbolId: 'src/q.ts#z', file: 'src/q.ts', depth: 2 },
        { symbolId: 'src/p.ts#b', file: 'src/p.ts', depth: 1 },
        { symbolId: 'src/x/a.ts#a', file: 'src/x/a.ts', depth: 1 },
      ]),
    ).toEqual(['src/y/b.ts', 'src/x/a.ts', 'src/p.ts', 'src/q.ts']);
    const many = Array.from({ length: 150 }, (_, i) => `f/${String(i).padStart(3, '0')}.ts`);
    const r = rankAll({
      changed,
      baseFiles: many,
      affected: [],
      ahal: [...many, ...many],
      cochange: [],
    });
    expect(Object.keys(r)).toEqual([...METHODS]);
    expect(r.ahal).toHaveLength(100);
    expect(r.directory).toHaveLength(100);
    expect(r.changed_files).toEqual(['src/y/b.ts', 'src/x/a.ts']);
  });

  it('co-change keeps the best confidence per partner, ties by support then path', () => {
    const pair = (from: string, to: string, confidence: number, support: number) => ({
      from,
      to,
      confidence,
      support,
      commitsFrom: 10,
    });
    expect(
      cochangeRanking(
        [
          { path: 'a.ts', lines: 1 },
          { path: 'b.ts', lines: 1 },
        ],
        [
          pair('a.ts', 'p.ts', 0.2, 2),
          pair('b.ts', 'p.ts', 0.6, 3),
          pair('a.ts', 'q.ts', 0.6, 5),
          pair('a.ts', 'r.ts', 0.6, 5),
          pair('a.ts', 'b.ts', 0.9, 9), // changed: not a partner
          pair('z.ts', 's.ts', 1, 9), // not from a changed file
          pair('a.ts', 'p.ts', 0.6, 3), // same as best: no change
        ],
      ),
    ).toEqual(['a.ts', 'b.ts', 'q.ts', 'r.ts', 'p.ts']);
  });
});

describe('metrics', () => {
  const labels = new Set(['a.ts', 'b.ts', 'c.ts', 'd.ts']);
  it('recall and precision at k', () => {
    const ranked = ['a.ts', 'x.ts', 'b.ts'];
    const s = scoreRanking(ranked, labels)!;
    expect(s.recall[5]).toBe(0.5);
    expect(s.precisionAt10).toBe(0.2);
    expect(s.precisionAt25).toBe(0.08);
    expect(scoreRanking(ranked, new Set())).toBeNull();
  });

  it('scores primary and beyond-the-diff, and summarises macro averages', () => {
    const rankings = Object.fromEntries(METHODS.map((m) => [m, ['a.ts', 'b.ts']])) as Record<
      (typeof METHODS)[number],
      string[]
    >;
    rankings.ahal = ['a.ts', 'c.ts', 'b.ts'];
    const s = scorePr(rankings, ['a.ts', 'c.ts'], ['a.ts']);
    expect(s.primary!.ahal.recall[10]).toBe(1);
    expect(s.primary!.static.recall[10]).toBe(0.5);
    expect(s.beyondDiff!.ahal.recall[5]).toBe(1);
    expect(s.beyondDiff!.static.recall[5]).toBe(0);
    expect(scorePr(rankings, ['a.ts'], ['a.ts']).beyondDiff).toBeNull();
    const sum = summarise([s.primary, null, scorePr(rankings, ['z.ts'], []).primary]);
    expect(sum.find((m) => m.method === 'ahal')).toMatchObject({ prs: 2, recall: { 10: 0.5 } });
    expect(summarise([])[0]).toMatchObject({ prs: 0, precisionAt10: 0 });
    expect(stopRule(sum)).toMatchObject({ margin: 0.25, triggered: false });
  });

  it('test-selection recall and CI time saved', () => {
    expect(testSelectionSummary([])).toBeNull();
    expect(testSelectionSummary([{ killing: [], selected: [], durations: null }])).toBeNull();
    const t = testSelectionSummary([
      { killing: ['t1', 't2'], selected: ['t1'], durations: { t1: 10, t2: 30, t3: 60 } },
      { killing: ['t3'], selected: ['t3'], durations: null },
      { killing: ['t4'], selected: [], durations: { t4: 0 } },
    ])!;
    expect(t).toEqual({ prs: 3, recall: 0.5, ciTimeSaved: 0.9 });
    expect(
      testSelectionSummary([{ killing: ['a'], selected: ['a'], durations: null }])!.ciTimeSaved,
    ).toBeNull();
  });
});

describe('preregistration gate', () => {
  it('allows an official run only when frozen, recorded and unchanged', () => {
    const draft = '# P\n\n> **Status: DRAFT – NOT FROZEN.**\n';
    const frozen = '# P\n\n> **Status: FROZEN** on 2026-12-10.\n';
    expect(preregistrationStatus(draft, null)).toMatchObject({
      frozen: false,
      officialAllowed: false,
    });
    expect(() => assertOfficialAllowed(preregistrationStatus(draft, null))).toThrow(
      OfficialRunRefused,
    );
    expect(preregistrationStatus(frozen, null).reason).toMatch(/missing/);
    expect(preregistrationStatus(frozen, 'sha256:00').reason).toMatch(/changed after freezing/);
    const ok = preregistrationStatus(frozen, `${sha256(frozen)}\n`);
    expect(ok).toMatchObject({ frozen: true, officialAllowed: true, reason: null });
    expect(() => assertOfficialAllowed(ok)).not.toThrow();
    expect(sha256('abc')).toBe(
      'sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });
});

describe('run assembly and reports', () => {
  const meta: RunMeta = {
    repo: 'demo',
    url: 'https://github.com/acme/demo',
    pin: sha(20),
    minedHead: sha(20),
    official: false,
    preregistrationHash: sha256('draft'),
    config: {
      split: 'evaluation',
      sampleSize: 100,
      window: { fitShare: 0.7, maturityDays: 60 },
      scip: true,
      install: false,
      mutationSample: 1,
    },
    window: {
      evalStartSeq: 14,
      maturityCutoff: 1_700_000_000,
      pinCommittedAt: 1_700_100_000,
      lineLength: 20,
    },
    sample: { eligible: 3, labelled: 2, sampled: 2 },
  };
  const rankings = Object.fromEntries(
    METHODS.map((m) => [m, ['a.ts', 'b.ts']]),
  ) as PrOutcome['rankings'];
  const ok: PrOutcome = {
    sha: sha(16),
    baseSha: sha(15),
    seq: 15,
    prNumber: 15,
    committedAt: 1_700_000_000,
    status: 'ok',
    error: null,
    changed: ['a.ts'],
    labels: { t2: ['a.ts', 'c.ts'], t3: ['a.ts'], all: ['a.ts', 'c.ts'], fixes: [] },
    rankings: { ...rankings!, cochange: ['a.ts', 'c.ts'] },
    inputHash: sha256('x'),
    selectedTests: ['t.test.ts'],
    t1: {
      status: 'ok',
      error: null,
      mutants: { total: 4, killed: 2, survived: 1, noCoverage: 1, timeout: 0, other: 0 },
      killingTests: ['t.test.ts', 'u.test.ts'],
      structural: ['a.ts', 'b.ts'],
      durations: { 't.test.ts': 100, 'u.test.ts': 300 },
      wallMs: 1,
    },
  };
  const failed: PrOutcome = {
    ...ok,
    sha: sha(17),
    status: 'failed',
    error: 'index failed | timeout',
    rankings: null,
    t1: null,
  };

  it('assembles summaries, a deterministic run ID and a valid E14 Backtest', () => {
    const run = assembleRun(meta, [ok, failed]);
    expect(run.runId).toMatch(/^bt_[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(assembleRun(meta, [ok, failed]).runId).toBe(run.runId);
    expect(assembleRun({ ...meta, official: true }, [ok, failed]).runId).not.toBe(run.runId);
    // A different engine result for the same PRs is a different run; T1 wall time is not part of the identity.
    const moved = { ...ok, rankings: { ...ok.rankings!, ahal: [...ok.rankings!.ahal].reverse() } };
    expect(assembleRun(meta, [moved, failed]).runId).not.toBe(run.runId);
    const slower = { ...ok, t1: ok.t1 && { ...ok.t1, wallMs: ok.t1.wallMs + 1 } };
    expect(assembleRun(meta, [slower, failed]).runId).toBe(run.runId);
    expect(run.summary).toMatchObject({ scored: 1, failed: 1 });
    expect(run.summary.stopRule).toMatchObject({ ahal: 0.5, cochange: 1, triggered: true });
    expect(run.summary.testSelection).toEqual({ prs: 1, recall: 0.5, ciTimeSaved: 0.75 });
    const bt = toBacktest(run, '2026-12-06T00:00:00Z');
    expect(BacktestSchema.safeParse(bt).success).toBe(true);
    expect(bt.labelTiers).toEqual(['T1', 'T2', 'T3']);
    expect(bt.methods.map((m) => m.method)).toEqual([...METHODS]);
    const noT1 = assembleRun(meta, [{ ...ok, t1: null }]);
    expect(toBacktest(noT1, '2026-12-06T00:00:00Z')).toMatchObject({
      labelTiers: ['T2', 'T3'],
      testSelection: null,
    });
  });

  it('renders the report, the CSV and states where AHAL loses', () => {
    const run = assembleRun(meta, [ok, failed]);
    const md = renderMarkdown(run, ['A note.']);
    expect(md).toMatch(/^# Backtest: demo \(EXPLORATORY\)/);
    expect(md).toContain('> **Exploratory run.**');
    expect(md).toContain('recall@10: AHAL 50.0 loses to cochange 100.0');
    expect(md).toContain('**not met (triggered)**');
    expect(md).toContain('index failed | timeout');
    expect(md).toContain('- A note.');
    expect(md).not.toMatch(/\n{3}/);
    expect(
      renderMarkdown(assembleRun({ ...meta, official: true }, [{ ...ok, t1: null }])),
    ).toContain('Official run under the frozen preregistration');
    expect(whereAhalLoses([], 'x')).toEqual([]);
    const csv = renderCsv(run).trim().split('\n');
    expect(csv).toHaveLength(1 + 2 * METHODS.length);
    expect(csv[0]).toMatch(/^sha,pr,status,method,labels,recall_at_5/);
    expect(csv.at(-1)).toMatch(/,failed,static,2,,,,,,,,$/);
    expect(stableJson({ b: 1, a: [{ d: 1, c: 2 }] })).toBe(
      '{\n  "a": [\n    {\n      "c": 2,\n      "d": 1\n    }\n  ],\n  "b": 1\n}\n',
    );
  });
});
