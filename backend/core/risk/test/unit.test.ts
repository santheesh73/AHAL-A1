import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { computeImpact } from '@ahal/core-impact';

import {
  bandOf,
  buildPredictionReport,
  computeTerms,
  FIXTURE_META,
  fixtureContext,
  largestRemainder,
  linesChanged,
  manifestFromPackageJson,
  manifestFor,
  percentile,
  predictionInputText,
  repoStats,
  runnerOf,
  scoreRisk,
  estimateMinutesSaved,
  selectTests,
  shellQuote,
  TERM_NAMES,
  testCommand,
  V0_HANDSET,
  workspaceOfTree,
  type BuildReportInput,
  type RiskWeights,
  type TermValue,
} from '../src/index.js';
import { call, modified, snap, sym, unresolved } from './helpers.js';

const terms = (values: number[]): TermValue[] =>
  TERM_NAMES.map((name, i) => ({
    name,
    rawValue: values[i]!,
    normalized: values[i]!,
    explanation: `${name} explained`,
  }));

describe('scoreRisk', () => {
  it('scores σ(β0 + Σβz), bands at 30 / 65 and splits contributions exactly', () => {
    const r = scoreRisk(terms([0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5]), V0_HANDSET);
    // −3 + 0.5 · 7.0 = 0.5 → σ = 0.622
    expect(r.score).toBe(62);
    expect(r.band).toBe('medium');
    expect(r.calibrated).toBe(false);
    expect(r.weightsVersion).toBe('v0-handset');
    expect(r.terms.reduce((s, t) => s + t.contribution, 0)).toBe(62);
    expect(r.terms[0]!.name).toBe('public_surface');
    expect(r.terms.map((t) => t.contribution)).toEqual(
      [...r.terms.map((t) => t.contribution)].sort((a, b) => b - a),
    );
    expect(scoreRisk(terms([1, 1, 1, 1, 1, 1, 1]), V0_HANDSET)).toMatchObject({
      score: 98,
      band: 'high',
    });
  });

  it('gives score 0 when no term carries signal, and 0 to negatively weighted terms', () => {
    const zero = scoreRisk(terms([0, 0, 0, 0, 0, 0, 0]), V0_HANDSET);
    expect(zero.score).toBe(0);
    expect(zero.band).toBe('low');
    expect(zero.terms.every((t) => t.contribution === 0)).toBe(true);
    expect(zero.terms.map((t) => t.name)).toEqual([...TERM_NAMES].sort());

    const negative: RiskWeights = {
      ...V0_HANDSET,
      terms: { ...V0_HANDSET.terms, size: -2 },
    };
    const r = scoreRisk(terms([0.5, 0, 0, 0, 0, 0, 1]), negative);
    expect(r.terms.find((t) => t.name === 'size')!.contribution).toBe(0);
    expect(r.terms.find((t) => t.name === 'fan_in')!.contribution).toBe(r.score);
  });

  it('rejects bad terms and weights', () => {
    expect(() => scoreRisk(terms([0, 0, 0, 0, 0, 0, 0]).slice(1), V0_HANDSET)).toThrow(RangeError);
    expect(() => scoreRisk(terms([2, 0, 0, 0, 0, 0, 0]), V0_HANDSET)).toThrow(/\[0, 1\]/);
    expect(() =>
      scoreRisk(terms([0, 0, 0, 0, 0, 0, 0]), { ...V0_HANDSET, intercept: Number.NaN }),
    ).toThrow(/intercept/);
    expect(() => scoreRisk(terms([0, 0, 0, 0, 0, 0, 0]), { ...V0_HANDSET, version: '' })).toThrow(
      /version/,
    );
    expect(() =>
      scoreRisk(terms([0, 0, 0, 0, 0, 0, 0]), {
        ...V0_HANDSET,
        terms: { ...V0_HANDSET.terms, depth: Infinity },
      }),
    ).toThrow(/depth/);
  });

  it('property: contributions are non-negative integers summing to the score, sorted desc then by name', () => {
    const unit = fc.double({ min: 0, max: 1, noNaN: true });
    const weight = fc.double({ min: -3, max: 5, noNaN: true });
    fc.assert(
      fc.property(
        fc.array(unit, { minLength: 7, maxLength: 7 }),
        fc.array(weight, { minLength: 7, maxLength: 7 }),
        fc.double({ min: -6, max: 3, noNaN: true }),
        (z, b, b0) => {
          const w: RiskWeights = {
            version: 'p',
            calibrated: true,
            intercept: b0,
            terms: Object.fromEntries(TERM_NAMES.map((n, i) => [n, b[i]!])) as RiskWeights['terms'],
          };
          const r = scoreRisk(terms(z), w);
          expect(Number.isInteger(r.score) && r.score >= 0 && r.score <= 100).toBe(true);
          expect(r.terms).toHaveLength(7);
          for (const t of r.terms)
            expect(Number.isInteger(t.contribution) && t.contribution >= 0).toBe(true);
          const sum = r.terms.reduce((s, t) => s + t.contribution, 0);
          const signal = TERM_NAMES.some((_, i) => b[i]! * z[i]! > 0);
          expect(sum).toBe(signal ? r.score : 0);
          if (!signal) expect(r.score).toBe(0);
          for (let i = 1; i < 7; i++) {
            const [p, q] = [r.terms[i - 1]!, r.terms[i]!];
            expect(
              p.contribution > q.contribution ||
                (p.contribution === q.contribution && p.name < q.name),
            ).toBe(true);
          }
          expect(r.band).toBe(bandOf(r.score));
        },
      ),
    );
  });

  it('largest remainder breaks ties by key', () => {
    const split = largestRemainder(10, [
      { key: 'b', value: 1 },
      { key: 'a', value: 1 },
      { key: 'c', value: 1 },
    ]);
    expect(Object.fromEntries(split)).toEqual({ a: 4, b: 3, c: 3 });
    expect(bandOf(29)).toBe('low');
    expect(bandOf(30)).toBe('medium');
    expect(bandOf(65)).toBe('medium');
    expect(bandOf(66)).toBe('high');
  });
});

// A small world: price (changed) ← a ← b ← GET /x (route); tax (changed, untested); a deep test chain.
const chain = Array.from({ length: 8 }, (_, i) => `src/c${i}.ts#c${i}`);
const symbols = [
  sym('src/core.ts'),
  sym('src/core.ts#price', { lineStart: 1, lineEnd: 3 }),
  sym('src/core.ts#tax', { lineStart: 5, lineEnd: 7 }),
  sym('src/a.ts#a', { isExported: false }),
  sym('src/b.ts#b', { isExported: false }),
  sym('src/api.ts#route(GET /x)', { kind: 'route', name: 'GET /x' }),
  ...chain.map((id) => sym(id, { isExported: false })),
  sym('test/deep.test.ts#suite', { isTest: true }),
  sym('test/deep.test.ts', { isTest: true }),
  sym('src/lonely.ts#lonely'),
];
const edges = [
  call('src/a.ts#a', 'src/core.ts#price'),
  call('src/b.ts#b', 'src/a.ts#a'),
  call('src/api.ts#route(GET /x)', 'src/b.ts#b'),
  unresolved('src/a.ts#a', 3),
  call(chain[0]!, 'src/core.ts#price'),
  ...chain.slice(1).map((id, i) => call(id, chain[i]!)),
  call('test/deep.test.ts#suite', chain[7]!),
];
const base = snap(symbols, edges, 'base');
const head = snap(symbols, edges, 'head');
const diff = [
  modified('src/core.ts', [
    [2, 2],
    [6, 6],
  ]),
];
const impact = computeImpact({ base, head, diff });

const input = (over: Partial<BuildReportInput> = {}): BuildReportInput => ({
  meta: { ...FIXTURE_META, tier: 'full' },
  base,
  head,
  diff,
  impact,
  history: {
    missingPartners: [
      { file: 'src/core.ts', partner: 'src/core.css', support: 5, confidence: 0.8 },
      { file: 'src/core.ts', partner: 'src/b.ts', support: 4, confidence: 0.5 },
      { file: 'src/core.ts', partner: 'src/core.css', support: 3, confidence: 0.4 },
    ],
    files: [{ file: 'src/core.ts', commits: 10, bugInducing: 2 }],
  },
  repoStats: repoStats(head),
  weights: V0_HANDSET,
  tests: {
    manifests: [manifestFromPackageJson('', '{"devDependencies":{"vitest":"5.1.2"}}')],
    packageManager: 'pnpm',
  },
  ...over,
});

describe('terms', () => {
  it('explains each term and normalises it', () => {
    const t = computeTerms({
      impact,
      diff,
      history: input().history,
      repoStats: repoStats(head),
      testedChanged: new Set(['src/core.ts#price']),
    });
    const by = Object.fromEntries(t.map((x) => [x.name, x]));
    expect(t.map((x) => x.name)).toEqual([...TERM_NAMES]);
    expect(by.fan_in).toMatchObject({
      rawValue: 2,
      explanation: '2 symbols depend directly on the changed code',
    });
    expect(by.fan_in!.normalized).toBeGreaterThan(0.5);
    expect(by.depth).toMatchObject({ rawValue: 6, normalized: 1 });
    expect(by.public_surface).toMatchObject({
      rawValue: 1,
      explanation: 'Reaches 1 route, job or exported API',
    });
    expect(by.test_gap).toMatchObject({
      rawValue: 0.5,
      explanation: '1 of 2 changed symbols has no test',
    });
    // mean(max confidence 0.8, 2 / 10) = 0.5
    expect(by.history).toMatchObject({
      rawValue: 0.5,
      explanation:
        '2 usual co-change partners are not in this diff; the changed files induced bugs in 2 of 10 commits',
    });
    expect(by.uncertainty).toMatchObject({
      rawValue: 1,
      explanation: '1 reference could not be resolved',
    });
    expect(by.size).toMatchObject({ rawValue: 4, explanation: '4 lines changed in 1 file' });
  });

  it('handles a change without dependents, history, statistics or testable code', () => {
    const lonely = computeImpact({ base, head, diff: [modified('src/lonely.ts')] });
    const t = Object.fromEntries(
      computeTerms({
        impact: lonely,
        diff: [],
        history: null,
        repoStats: null,
        testedChanged: new Set(),
      }).map((x) => [x.name, x]),
    );
    expect(t.fan_in!.explanation).toBe('Nothing depends directly on the changed code');
    expect(t.fan_in!.normalized).toBe(0);
    // With statistics too: most symbols have no dependents, but no dependents is still 0, not a mid-rank share.
    const withStats = computeTerms({
      impact: lonely,
      diff: [],
      history: null,
      repoStats: repoStats(head),
      testedChanged: new Set(),
    });
    expect(withStats.find((x) => x.name === 'fan_in')!.normalized).toBe(0);
    // Tests calling the change are not fan-in.
    const testedOnly = snap(
      [sym('src/u.ts#u'), sym('src/u.test.ts#t')],
      [call('src/u.test.ts#t', 'src/u.ts#u')],
    );
    const tu = computeImpact({ base: testedOnly, head: testedOnly, diff: [modified('src/u.ts')] });
    expect(
      computeTerms({
        impact: tu,
        diff: [],
        history: null,
        repoStats: repoStats(testedOnly),
        testedChanged: new Set(),
      }).find((x) => x.name === 'fan_in'),
    ).toMatchObject({ rawValue: 0, normalized: 0 });
    expect(t.depth!.explanation).toBe('Impact does not propagate beyond the changed code');
    expect(t.history!.explanation).toBe('No history available for this repository yet');
    expect(t.public_surface!.explanation).toBe('Reaches no route, job or exported API');
    expect(t.uncertainty!.explanation).toBe('Every reference in the affected code was resolved');
    expect(t.size!.explanation).toBe('0 lines changed in 0 files');
    const empty = computeImpact({ base, head, diff: [] });
    const e = Object.fromEntries(
      computeTerms({
        impact: empty,
        diff: [],
        history: { missingPartners: [], files: [] },
        repoStats: { fanInLog1p: [] },
        testedChanged: new Set(),
      }).map((x) => [x.name, x]),
    );
    expect(e.test_gap!.explanation).toBe('No changed code that a test could cover');
    expect(e.public_surface!.explanation).toBe('Reaches no route, job or exported API');
    expect(e.history!.explanation).toBe(
      'No usual co-change partner is missing; the changed files have no history in the window',
    );
    const one = computeTerms({
      impact,
      diff,
      history: { missingPartners: [input().history!.missingPartners[0]!], files: [] },
      repoStats: null,
      testedChanged: new Set(),
    });
    expect(one.find((x) => x.name === 'fan_in')!.explanation).toMatch(/no repository statistics/);
    expect(one.find((x) => x.name === 'history')!.explanation).toMatch(
      /^1 usual co-change partner is/,
    );
  });

  it('percentile is the mid-rank share', () => {
    expect(percentile([], 3)).toBe(0);
    expect(percentile([1, 2, 3, 4], 3)).toBe(0.625);
    expect(percentile([1, 2], 9)).toBe(1);
    expect(linesChanged([modified('x', [[1, 3]])])).toBe(6);
  });
});

describe('test selection', () => {
  it('reaches tests up to 10 levels away and reports untested changed symbols as gaps', () => {
    const s = selectTests({ ...input().tests, base, head, impact, diff });
    expect(s.tests.selected).toEqual([
      { testId: 'test/deep.test.ts', file: 'test/deep.test.ts', name: null, via: 'static' },
    ]);
    expect(s.tests).toMatchObject({
      selectedCount: 1,
      totalTestFiles: 1,
      runner: 'vitest',
      command: 'pnpm vitest run test/deep.test.ts',
      estMinutesSaved: null,
      narrowedFrom: null,
    });
    expect([...s.testedChanged]).toEqual(['src/core.ts#price']);
    expect(s.gaps.map((g) => g.symbolId)).toEqual(['src/core.ts#tax']);
  });

  it('estimates minutes saved from pre-base CI durations, only with durations for 80% of test files', () => {
    const files = new Set(['a.test.ts', 'b.test.ts', 'c.test.ts', 'd.test.ts', 'e.test.ts']);
    const selected = new Set(['a.test.ts']);
    const d = { 'a.test.ts': 60_000, 'b.test.ts': 90_000, 'c.test.ts': 30_000, 'd.test.ts': 6_000 };
    expect(estimateMinutesSaved(files, selected, d)).toBe(2.1); // b + c + d; e unknown
    expect(estimateMinutesSaved(files, selected, { 'a.test.ts': 1, 'b.test.ts': 1 })).toBeNull();
    expect(estimateMinutesSaved(files, selected, undefined)).toBeNull();
    expect(estimateMinutesSaved(new Set(), selected, d)).toBeNull();
    // Exactly 80 % of 5 files known (4) is enough; 3 of 5 is not.
    const five = new Set(['1.t', '2.t', '3.t', '4.t', '5.t']);
    const known = (n: number) => Object.fromEntries([...five].slice(0, n).map((f) => [f, 60_000]));
    expect(estimateMinutesSaved(five, new Set(), known(4))).toBe(4);
    expect(estimateMinutesSaved(five, new Set(), known(3))).toBeNull();
    // Through selectTests: deep.test.ts is the only test file and it is selected, so nothing is saved.
    const s = selectTests({
      ...input().tests,
      durations: { 'test/deep.test.ts': 120_000 },
      base,
      head,
      impact,
      diff,
    });
    expect(s.tests.estMinutesSaved).toBe(0);
  });

  it('property: minutes saved lie between 0 and running every file, and shrink as more is selected', () => {
    fc.assert(
      fc.property(
        fc.uniqueArray(fc.string({ minLength: 1, maxLength: 6 }), { minLength: 1, maxLength: 20 }),
        fc.array(fc.integer({ min: 0, max: 3_600_000 }), { minLength: 20, maxLength: 20 }),
        fc.array(fc.boolean(), { minLength: 20, maxLength: 20 }),
        (names, ms, pick) => {
          const files = new Set(names);
          const durations = Object.fromEntries(names.map((n, i) => [n, ms[i]!]));
          const selected = new Set(names.filter((_, i) => pick[i]));
          const all = estimateMinutesSaved(files, new Set(), durations)!;
          const some = estimateMinutesSaved(files, selected, durations)!;
          const none = estimateMinutesSaved(files, files, durations)!;
          expect(none).toBe(0);
          expect(some).toBeGreaterThanOrEqual(0);
          expect(some).toBeLessThanOrEqual(all + 1e-9);
        },
      ),
    );
  });

  it('unions coverage, narrows to affected projects and runs changed test files', () => {
    const coverage = [
      {
        testFile: 'test/deep.test.ts',
        file: 'src/core.ts',
        ranges: [[6, 6]] as [number, number][],
      },
      {
        testFile: 'test/gone.test.ts',
        file: 'src/core.ts',
        ranges: [[2, 2]] as [number, number][],
      },
      {
        testFile: 'test/deep.test.ts',
        file: 'src/other.ts',
        ranges: [[2, 2]] as [number, number][],
      },
    ];
    const s = selectTests({ ...input().tests, coverage, base, head, impact, diff });
    expect(s.tests.selected.map((t) => t.via)).toEqual(['both']);
    // A test outside every package is never narrowed away…
    const workspace = { tool: 'turborepo' as const, affectedDirs: ['packages/x'] };
    const rootTest = selectTests({ ...input().tests, workspace, base, head, impact, diff });
    expect(rootTest.tests).toMatchObject({ selectedCount: 1, narrowedFrom: 'turborepo' });
    // …one inside an unaffected package is (runner still found at the root).
    const narrowed = selectTests({
      ...input().tests,
      manifests: [...input().tests.manifests, manifestFromPackageJson('test', '{}')],
      workspace,
      base,
      head,
      impact,
      diff,
    });
    expect(narrowed.tests).toMatchObject({
      selectedCount: 0,
      command: '',
      narrowedFrom: 'turborepo',
      runner: 'vitest',
    });

    const testDiff = [modified('test/deep.test.ts')];
    const own = selectTests({
      ...input().tests,
      base,
      head,
      impact: computeImpact({ base, head, diff: testDiff }),
      diff: testDiff,
    });
    expect(own.tests.selected.map((t) => t.file)).toEqual(['test/deep.test.ts']);
    expect(own.gaps).toEqual([]);

    const onlyCoverage = selectTests({
      manifests: [],
      packageManager: null,
      coverage: [{ testFile: 'test/deep.test.ts', file: 'src/lonely.ts', ranges: [[1, 9]] }],
      base,
      head,
      impact: computeImpact({ base, head, diff: [modified('src/lonely.ts')] }),
      diff: [modified('src/lonely.ts')],
    });
    expect(onlyCoverage.tests).toMatchObject({ runner: 'unknown', command: '' });
    expect(onlyCoverage.tests.selected[0]!.via).toBe('coverage');
  });

  it('stops the static search at 10 levels', () => {
    const at = (depth: number) => {
      const ids = Array.from({ length: depth - 1 }, (_, i) => `src/l${i}.ts#l${i}`);
      const world = snap(
        [sym('src/t.ts#target'), ...ids.map((id) => sym(id)), sym('t/x.test.ts#t')],
        [
          ...ids.map((id, i) => call(id, i === 0 ? 'src/t.ts#target' : ids[i - 1]!)),
          call('t/x.test.ts#t', ids.at(-1) ?? 'src/t.ts#target'),
        ],
      );
      const d = [modified('src/t.ts')];
      return selectTests({
        manifests: [],
        packageManager: null,
        base: world,
        head: world,
        impact: computeImpact({ base: world, head: world, diff: d }),
        diff: d,
      });
    };
    expect(at(10).tests.selectedCount).toBe(1);
    expect(at(10).gaps).toEqual([]);
    expect(at(11).tests.selectedCount).toBe(0);
    expect(at(11).gaps.map((g) => g.symbolId)).toEqual(['src/t.ts#target']);
  });

  it('matches coverage on old-side lines and old paths (coverage is collected at the base)', () => {
    const cov = (removed: [number, number][], added: [number, number][], oldPath = 'src/core.ts') =>
      selectTests({
        ...input().tests,
        coverage: [{ testFile: 'test/deep.test.ts', file: 'src/core.ts', ranges: [[1, 3]] }],
        base,
        head,
        impact: computeImpact({ base, head, diff: [] }),
        diff: [{ ...modified('src/moved.ts', added), oldPath, status: 'renamed', removed }],
      }).tests.selected.map((t) => t.via);
    expect(cov([[2, 3]], [])).toEqual(['coverage']); // deletion only
    expect(cov([], [[2, 2]])).toEqual([]); // pure insertion: no old-side line
    expect(cov([[2, 2]], [[9, 9]], 'src/other.ts')).toEqual([]);
  });

  it('finds the runner in an ancestor manifest when the nearest names none', () => {
    const world = snap(
      [sym('packages/a/src/x.ts#x'), sym('packages/a/x.test.ts#t')],
      [call('packages/a/x.test.ts#t', 'packages/a/src/x.ts#x')],
    );
    const d = [modified('packages/a/src/x.ts')];
    const s = selectTests({
      manifests: [
        manifestFromPackageJson('', '{"devDependencies":{"jest":"29"}}'),
        manifestFromPackageJson('packages/a', '{"name":"a"}'),
      ],
      packageManager: 'yarn',
      base: world,
      head: world,
      impact: computeImpact({ base: world, head: world, diff: d }),
      diff: d,
    });
    expect(s.tests).toMatchObject({
      runner: 'jest',
      command: 'yarn jest --runTestsByPath packages/a/x.test.ts',
    });
  });

  it('follows deleted symbols in the base graph', () => {
    const headNoPrice = snap(
      symbols.filter((s) => s.id !== 'src/core.ts#price'),
      edges.filter((e) => e.dst !== 'src/core.ts#price'),
      'head',
    );
    const del = computeImpact({ base, head: headNoPrice, diff });
    const s = selectTests({ ...input().tests, base, head: headNoPrice, impact: del, diff });
    expect(s.tests.selected.map((t) => t.file)).toEqual(['test/deep.test.ts']);
  });

  it('detects runners, builds commands and quotes paths', () => {
    const vite = manifestFromPackageJson(
      '',
      '{"scripts":{"test":"vitest run"},"dependencies":{"jest":"1"}}',
    );
    const jest = manifestFromPackageJson(
      'packages/a',
      '{"scripts":{"test":"jest --ci"},"peerDependencies":{"x":"1"}}',
    );
    const dep = manifestFromPackageJson(
      'packages/b',
      '{"devDependencies":{"jest":"29"},"scripts":{"lint":1}}',
    );
    expect([runnerOf(vite), runnerOf(jest), runnerOf(dep), runnerOf(undefined)]).toEqual([
      'vitest',
      'jest',
      'jest',
      'unknown',
    ]);
    expect(runnerOf(manifestFromPackageJson('', '[]'))).toBe('unknown');
    expect(dep.scripts).toEqual({});
    expect(manifestFor([vite, jest], 'packages/a/x.test.ts')).toBe(jest);
    expect(manifestFor([jest], 'src/x.test.ts')).toBeUndefined();
    expect(testCommand('jest', 'yarn', ['a b.test.ts', "it's.test.ts"])).toBe(
      `yarn jest --runTestsByPath 'a b.test.ts' 'it'\\''s.test.ts'`,
    );
    expect(testCommand('vitest', 'npm', ['x.test.ts'])).toBe('npx vitest run x.test.ts');
    expect(testCommand('vitest', null, [])).toBe('');
    expect(shellQuote('src/[id]/a.test.ts')).toBe(`'src/[id]/a.test.ts'`);
    expect(
      workspaceOfTree({
        'package.json': '{}',
        'packages/a/package.json': '{"devDependencies":{"jest":"1"}}',
        'yarn.lock': '',
      }),
    ).toEqual({
      manifests: [
        { dir: '', dependencies: [], scripts: {} },
        { dir: 'packages/a', dependencies: ['jest'], scripts: {} },
      ],
      packageManager: 'yarn',
    });
    expect(workspaceOfTree({ 'pnpm-lock.yaml': '' }).packageManager).toBe('pnpm');
    expect(workspaceOfTree({ 'package-lock.json': '' }).packageManager).toBe('npm');
    expect(workspaceOfTree({}).packageManager).toBeNull();
  });

  it('mixed runners give an unknown runner and no command', () => {
    const world = snap(
      [
        sym('src/x.ts#x'),
        sym('a/x.test.ts#t', { isTest: true }),
        sym('b/x.test.ts#t', { isTest: true }),
      ],
      [call('a/x.test.ts#t', 'src/x.ts#x'), call('b/x.test.ts#t', 'src/x.ts#x')],
    );
    const d = [modified('src/x.ts')];
    const s = selectTests({
      manifests: [
        manifestFromPackageJson('a', '{"devDependencies":{"jest":"1"}}'),
        manifestFromPackageJson('b', '{"devDependencies":{"vitest":"1"}}'),
      ],
      packageManager: 'pnpm',
      base: world,
      head: world,
      impact: computeImpact({ base: world, head: world, diff: d }),
      diff: d,
    });
    expect(s.tests).toMatchObject({ selectedCount: 2, runner: 'unknown', command: '' });
  });
});

describe('buildPredictionReport', () => {
  it('assembles a ranked report, history items and a consistent graph', () => {
    const { report, graph, inputHash } = buildPredictionReport(input(), fixtureContext());
    expect(report.inputHash).toBe(inputHash);
    expect(report.risk.terms.reduce((s, t) => s + t.contribution, 0)).toBe(report.risk.score);
    expect(report.items.map((i) => i.rank)).toEqual(report.items.map((_, i) => i + 1));
    expect(report.items[0]!.ref.symbol).toBe('src/core.ts#price');
    const css = report.items.find((i) => i.ref.symbol === 'src/core.css')!;
    expect(css).toMatchObject({ source: 'HISTORY', kind: 'file', depth: 1, isChanged: false });
    expect(css.evidence[0]).toMatchObject({
      edgeKind: 'cochange',
      resolution: null,
      cochange: { support: 5, confidence: 0.8 },
      from: { symbol: 'src/core.css', line: 1 },
      to: { symbol: 'src/core.ts', line: 1 },
    });
    const both = report.items.find((i) => i.ref.symbol === 'src/b.ts#b')!;
    expect(both.source).toBe('BOTH');
    // Both reasons: the static path, then the co-change link.
    expect(both.evidence.map((e) => e.edgeKind)).toEqual(['call', 'call', 'cochange']);
    expect(report.itemsTotal).toBe(graph.totalNodes);
    expect(report.testGaps.map((g) => g.ref.symbol)).toEqual(['src/core.ts#tax']);
    expect(report.unresolved).toMatchObject({ count: 1 });
    expect(report.warnings).toEqual([]);

    const ids = new Set(graph.nodes.map((n) => n.id));
    for (const e of graph.edges) expect(ids.has(e.source) && ids.has(e.target)).toBe(true);
    expect(graph.edges.filter((e) => e.edgeKind === 'cochange')).toHaveLength(2);
    expect(graph.nodes.find((n) => n.ref.symbol === 'src/core.ts#tax')!.hasTestGap).toBe(true);
    expect(Math.max(...graph.nodes.map((n) => n.riskContribution))).toBe(1);
  });

  it('is byte-identical for identical inputs and hashes every input', () => {
    const a = buildPredictionReport(input(), fixtureContext());
    const reordered = input({
      head: snap([...symbols].reverse(), [...edges].reverse(), 'head'),
      history: { ...input().history!, files: [...input().history!.files] },
    });
    const b = buildPredictionReport(reordered, fixtureContext());
    expect(JSON.stringify(b)).toBe(JSON.stringify(a));
    expect(predictionInputText(reordered)).toBe(predictionInputText(input()));
    const other = buildPredictionReport(
      input({ weights: { ...V0_HANDSET, version: 'v1' } }),
      fixtureContext(),
    );
    expect(other.inputHash).not.toBe(a.inputHash);
    const meta = buildPredictionReport(
      input({ meta: { ...FIXTURE_META, tier: 'full', durationMs: 9 } }),
      fixtureContext(),
    );
    expect(meta.inputHash).toBe(a.inputHash);
  });

  it('hashes reordered but equal inputs the same, and hashes tier and warnings', () => {
    const h = input().history!;
    const shuffled = input({
      diff: [...diff].reverse(),
      history: { missingPartners: [...h.missingPartners].reverse(), files: [...h.files].reverse() },
      tests: {
        ...input().tests,
        manifests: [manifestFromPackageJson('b', '{}'), ...input().tests.manifests].reverse(),
      },
    });
    const withB = input({
      tests: {
        ...input().tests,
        manifests: [...input().tests.manifests, manifestFromPackageJson('b', '{}')],
      },
    });
    const x = buildPredictionReport(withB, fixtureContext());
    const y = buildPredictionReport(shuffled, fixtureContext());
    expect(JSON.stringify(y)).toBe(JSON.stringify(x));

    const low = buildPredictionReport(
      input({ meta: { ...FIXTURE_META, tier: 'low_history' } }),
      fixtureContext(),
    );
    const base0 = buildPredictionReport(input(), fixtureContext());
    expect(low.report.warnings.map((w) => w.code)).toEqual(['low_history']);
    expect(low.inputHash).not.toBe(base0.inputHash);
    const warned = buildPredictionReport(
      input({
        meta: {
          ...FIXTURE_META,
          tier: 'full',
          warnings: [{ code: 'parse_timeout', message: 'slow' }],
        },
      }),
      fixtureContext(),
    );
    expect(warned.inputHash).not.toBe(base0.inputHash);
  });

  it('never lists a changed file as a missing partner or duplicates an item', () => {
    const { report, graph } = buildPredictionReport(
      input({
        history: {
          missingPartners: [
            { file: 'src/core.ts', partner: 'src/core.ts', support: 9, confidence: 0.9 },
            { file: 'src/core.ts', partner: 'src/lonely.ts', support: 2, confidence: 0.3 },
          ],
          files: [],
        },
      }),
      fixtureContext(),
    );
    const ids = report.items.map((i) => i.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(new Set(graph.nodes.map((n) => n.id)).size).toBe(graph.nodes.length);
    expect(report.items.filter((i) => i.source === 'HISTORY').map((i) => i.ref.symbol)).toEqual([
      'src/lonely.ts',
    ]);
  });

  it('appends weak co-change partners after every ranked item without changing score, items or old hashes', () => {
    const plain = buildPredictionReport(input(), fixtureContext());
    const h = input().history!;
    const partners = [
      { file: 'src/core.ts', partner: 'src/weak-b.ts', support: 1, confidence: 0.1 },
      { file: 'src/core.ts', partner: 'src/weak-a.ts', support: 2, confidence: 0.1 },
      { file: 'src/core.ts', partner: 'src/core.css', support: 1, confidence: 0.05 },
      { file: 'src/core.ts', partner: 'src/weak-c.ts', support: 1, confidence: 0.2 },
      { file: 'src/core.ts', partner: 'src/weak-c.ts', support: 1, confidence: 0.15 },
    ];
    const out = buildPredictionReport(input({ history: { ...h, partners } }), fixtureContext());
    // Score, listed items and the item total are unchanged; the graph gains the new files, last, by confidence.
    expect(out.report.risk).toEqual(plain.report.risk);
    expect(out.report.items).toEqual(plain.report.items);
    expect(out.report.itemsTotal).toBe(plain.report.itemsTotal);
    const files = out.graph.nodes.map((n) => n.ref.file);
    expect(files.slice(0, plain.graph.nodes.length)).toEqual(
      plain.graph.nodes.map((n) => n.ref.file),
    );
    expect(files.slice(plain.graph.nodes.length)).toEqual([
      'src/weak-c.ts',
      'src/weak-a.ts',
      'src/weak-b.ts',
    ]);
    expect(out.graph.nodes.at(-1)).toMatchObject({
      source: 'HISTORY',
      riskContribution: 0,
      depth: 1,
    });
    // Without partners the hash is the B4 one; with them it differs and ignores their order.
    expect(buildPredictionReport(input({ history: { ...h } }), fixtureContext()).inputHash).toBe(
      plain.inputHash,
    );
    expect(out.inputHash).not.toBe(plain.inputHash);
    const reordered = buildPredictionReport(
      input({ history: { ...h, partners: [...partners].reverse() } }),
      fixtureContext(),
    );
    expect(reordered.inputHash).toBe(out.inputHash);
  });

  it('collapses irrelevant items, caps the graph and adds warnings', () => {
    // 60 changed symbols (changed items are never floored) with an UNRESOLVED call each.
    const many = Array.from({ length: 60 }, (_, i) =>
      sym(`src/big.ts#f${String(i).padStart(2, '0')}`, {
        lineStart: i * 3 + 1,
        lineEnd: i * 3 + 2,
      }),
    );
    const world = snap(
      many,
      many.map((m) => unresolved(m.id, m.lineStart)),
    );
    const d = [modified('src/big.ts', [[1, 180]])];
    const out = buildPredictionReport(
      {
        ...input(),
        meta: {
          ...FIXTURE_META,
          tier: 'low_history',
          warnings: [{ code: 'parse_timeout', message: 'slow' }],
        },
        base: world,
        head: world,
        diff: d,
        impact: computeImpact({ base: world, head: world, diff: d }),
        history: null,
        graphLimit: 10,
      },
      fixtureContext(),
    );
    expect(out.report.items).toHaveLength(50);
    expect(out.report.itemsTotal).toBe(60);
    expect(out.graph).toMatchObject({ totalNodes: 60, truncated: true });
    expect(out.graph.nodes).toHaveLength(10);
    expect(out.report.warnings.map((w) => w.code)).toEqual([
      'high_unresolved',
      'low_history',
      'parse_timeout',
    ]);

    const lonely = [modified('src/lonely.ts')];
    const small = buildPredictionReport(
      {
        ...input(),
        diff: lonely,
        impact: computeImpact({ base, head, diff: lonely }),
        history: null,
      },
      fixtureContext(),
    );
    expect(small.report.items.map((i) => i.ref.symbol)).toEqual(['src/lonely.ts#lonely']);
    expect(() => buildPredictionReport({ ...input(), graphLimit: 0 }, fixtureContext())).toThrow(
      RangeError,
    );
  });

  it('floors low-risk items out of the report but keeps them in the graph', () => {
    // hub has 40 direct dependents; one far-away symbol hangs off a leaf.
    const deps = Array.from({ length: 40 }, (_, i) => `src/d${String(i).padStart(2, '0')}.ts#d`);
    const world = snap(
      [sym('src/hub.ts#hub'), sym('src/far.ts#far'), ...deps.map((id) => sym(id))],
      [...deps.map((id) => call(id, 'src/hub.ts#hub')), call('src/far.ts#far', deps[0]!)],
    );
    const d = [modified('src/hub.ts')];
    const out = buildPredictionReport(
      {
        ...input(),
        base: world,
        head: world,
        diff: d,
        impact: computeImpact({ base: world, head: world, diff: d }),
        history: null,
      },
      fixtureContext(),
    );
    expect(out.report.items.some((i) => i.ref.symbol === 'src/far.ts#far')).toBe(false);
    expect(out.graph.nodes.some((n) => n.ref.symbol === 'src/far.ts#far')).toBe(true);
    expect(out.report.itemsTotal).toBe(42);
  });

  it('fixture context makes contract-shaped IDs and hashes', () => {
    const ctx = fixtureContext();
    expect(ctx.itemId('src/a.ts#a')).toMatch(/^item_[0-9A-HJKMNP-TV-Z]{16}$/);
    expect(ctx.itemId('src/a.ts#a')).not.toBe(ctx.itemId('src/a.ts#b'));
    expect(ctx.hash('x')).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(ctx.blobUrl('src/[id].ts', 3)).toBe(
      'https://github.com/acme/fixture/blob/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/src/%5Bid%5D.ts#L3',
    );
  });
});
