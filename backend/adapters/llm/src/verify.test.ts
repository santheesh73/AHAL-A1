// The verifier against a seeded set of hallucinations (B10 done-when: 100 % of fake symbols, paths and numbers
// dropped) and against true sentences about the same report (they are kept).
import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import {
  GraphResponseSchema,
  PredictionReportSchema,
  type GraphResponse,
  type PredictionReport,
} from '@ahal/contracts';

import { splitSentences, verifySummaryAgainstGraph } from './verify.js';

const mock = (path: string): unknown =>
  (
    JSON.parse(
      readFileSync(new URL(`../../../../shared/contracts/mocks/${path}`, import.meta.url), 'utf8'),
    ) as { body: unknown }
  ).body;

const report: PredictionReport = PredictionReportSchema.parse(mock('E10/medium.json'));
const graph: GraphResponse = GraphResponseSchema.parse(mock('E11/small.json'));

/** Everything the report and graph say, as text: a fake must not occur anywhere in it. */
const corpus = JSON.stringify([report, graph]);
/**
 * The numbers the report states as facts (risk, counts, test selection, graph size), written out independently of the
 * verifier: a fake number is one not among them. Line numbers and IDs are not facts a summary may state.
 */
const factNumbers = new Set(
  [
    JSON.stringify(report.risk),
    JSON.stringify([
      report.itemsTotal,
      report.items.length,
      report.prNumber,
      report.testGaps.length,
    ]),
    JSON.stringify([
      report.tests.selectedCount,
      report.tests.totalTestFiles,
      report.tests.estMinutesSaved,
    ]),
    JSON.stringify([report.unresolved.count, report.unresolved.byReason, report.warnings.length]),
    JSON.stringify([
      graph.nodes.length,
      graph.totalNodes,
      graph.edges.length,
      report.tests.selected.length,
    ]),
  ].flatMap((text) =>
    [...text.matchAll(/\d+(?:\.\d+)?/g)].flatMap((m) => {
      const n = Number(m[0]);
      return [n, Math.round(n), Math.round(n * 10) / 10, Math.round(n * 1000) / 10].map(String);
    }),
  ),
);

/** mulberry32: a small seeded PRNG, so the set is the same on every run. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const SYLLABLES = [
  'ledger',
  'quota',
  'flux',
  'merge',
  'token',
  'cache',
  'audit',
  'parse',
  'bill',
  'sync',
];
const DIRS = [
  'src/payments',
  'src/core',
  'lib/util',
  'packages/server/src',
  'src/web/pages',
  'app',
];
const NUMBER_WORDS: [string, number][] = [
  ['five', 5],
  ['six', 6],
  ['eleven', 11],
  ['thirteen', 13],
  ['fifteen', 15],
  ['twenty', 20],
  ['thirty', 30],
  ['forty', 40],
  ['fifty', 50],
  ['ninety', 90],
  ['fifth', 5],
  ['ninth', 9],
];

const real = {
  fn: 'useSession',
  file: 'src/auth/csrf.ts',
  component: 'AccountMenu',
};

function fakeSet(seed: number, size: number): { sentence: string; kind: string }[] {
  const r = rng(seed);
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!;
  const cap = (s: string) => s[0]!.toUpperCase() + s.slice(1);
  const fresh = (make: () => string): string => {
    for (;;) {
      const s = make();
      if (!corpus.includes(s)) return s;
    }
  };
  const camel = () => fresh(() => pick(SYLLABLES) + cap(pick(SYLLABLES)) + cap(pick(SYLLABLES)));
  const pascal = () => fresh(() => cap(pick(SYLLABLES)) + cap(pick(SYLLABLES)));
  const word = () => fresh(() => cap(pick(SYLLABLES)) + pick(['er', 'or', 'ion', 'ity']));
  const snake = () => fresh(() => `${pick(SYLLABLES)}_${pick(SYLLABLES)}`);
  const path = () =>
    fresh(() => `${pick(DIRS)}/${pick(SYLLABLES)}-${pick(SYLLABLES)}.${pick(['ts', 'tsx', 'js'])}`);
  const num = () => {
    for (;;) {
      const n = r() < 0.3 ? Math.round(r() * 10000) / 100 : Math.floor(r() * 2000);
      if (!factNumbers.has(String(n))) return n;
    }
  };
  const sha = () =>
    fresh(() => Array.from({ length: 7 }, () => pick([...'0123456789abcdef'])).join('') + 'a1');
  const numberWord = () => {
    for (;;) {
      const [w, n] = pick(NUMBER_WORDS);
      if (!factNumbers.has(String(n))) return w;
    }
  };

  const templates: [string, () => string][] = [
    ['symbol in backticks', () => `The change to \`${camel()}\` raises the risk.`],
    ['symbol call', () => `Callers of ${camel()}() are affected through ${real.fn}.`],
    ['symbol bare', () => `It also reaches ${camel()} in the billing flow.`],
    ['class bare', () => `The ${pascal()} class depends on ${real.component}.`],
    ['capitalised word', () => `Most of the impact lands in ${word()} and its callers.`],
    ['dotted member', () => `${real.component} calls ${pascal()}.${camel()} on every render.`],
    ['snake case', () => `The ${snake()} helper has no test.`],
    ['path in backticks', () => `\`${path()}\` is the riskiest file.`],
    ['path bare', () => `Changes in ${path()} propagate to ${real.file}.`],
    ['directory', () => `Everything under ${pick(DIRS)}/${pick(SYLLABLES)} is affected.`],
    ['number', () => `${num()} symbols depend on \`${real.fn}\`.`],
    ['percentage', () => `The score is driven ${num()}% by fan-in.`],
    ['decimal', () => `Selecting these tests saves about ${num()} minutes.`],
    ['number word', () => `Impact reaches ${numberWord()} modules beyond \`${real.file}\`.`],
    ['score', () => `The risk score is ${num()} out of 100.`],
    ['commit', () => `The regression was introduced in commit ${sha()}.`],
    ['url', () => `See https://example.com/${pick(SYLLABLES)} for details.`],
    ['number in backticks', () => `\`${num()}\` files changed.`],
    ['mention', () => `Ask @${pick(SYLLABLES)}-team to review \`${real.fn}\`.`],
    ['issue reference', () => `This repeats the bug fixed in #${1000 + Math.floor(r() * 9000)}.`],
  ];
  const out: { sentence: string; kind: string }[] = [];
  for (let i = 0; i < size; i++) {
    const [kind, make] = templates[i % templates.length]!;
    out.push({ kind, sentence: make() });
  }
  return out;
}

describe('verifySummaryAgainstGraph', () => {
  const fakes = fakeSet(20261218, 400);

  it('drops 100 % of a seeded set of 400 fake symbols, paths and numbers', () => {
    expect(new Set(fakes.map((f) => f.kind)).size).toBe(20);
    const kept = fakes.filter((f) => verifySummaryAgainstGraph(f.sentence, report, graph).summary);
    expect(kept).toEqual([]);
  });

  it('drops the fake sentence and keeps the true one in a mixed draft', () => {
    for (const f of fakes.slice(0, 40)) {
      const draft = `The risk score is 48, a medium risk. ${f.sentence}`;
      const r = verifySummaryAgainstGraph(draft, report, graph);
      expect(r.summary?.text).toBe('The risk score is 48, a medium risk.');
      expect(r.dropped).toHaveLength(1);
      expect(r.dropped[0]!.sentence).toBe(f.sentence);
    }
  });

  it('drops the bypasses found in review (numbers glued to text, capitalised names anywhere, compounds)', () => {
    const bypasses = [
      'The tests take 977ms longer.',
      'The score rose by 977x.',
      'This affects 3-977 callers.',
      'Approximately -977 tests fail.',
      'Impact reaches \uFF19\uFF17\uFF17 modules.',
      'Around 9e9 callers are affected.',
      'This was fixed in GH-4242.',
      'Invoice changes ripple into `useSession`.',
      'Risk: Invoice depends on `useSession`.',
      'It also reaches Invoice-handler in billing.',
      'Invoice::charge is affected.',
      'Invoice#charge is affected.',
      'It reaches \u00CFnvoice and others.',
      'The billing-gateway.py module is untested.',
      'It was introduced in deadbeefcafe.',
      'The ratio is 977/1000.',
    ];
    const kept = bypasses.filter((b) => verifySummaryAgainstGraph(b, report, graph).summary);
    expect(kept).toEqual([]);
  });

  const TRUE = [
    'The risk score is 48 out of 100, a medium risk.',
    '17 symbols depend on the changed code, and impact propagates 3 levels.',
    '`useSession` and `AccountMenu` are affected through `src/auth/csrf.ts`.',
    'The change reaches 1 HTTP route, `GET /account`, which is public surface.',
    'Running 2 of 412 test files saves about 6.25 minutes.',
    'One of the two changed symbols has no test, so test_gap adds 6 points.',
    'Fan-in contributes 12 points; verifyCsrf in src/auth is ranked among the top items.',
    'The graph shows `calculateTotal` calling `roundHalfEven` and `InvoiceLine`.',
    'Risk: the score is 48/100.',
    'It changes AccountMenu, which calls useSession.',
  ];

  it('keeps sentences whose every name and number is in the report or graph', () => {
    for (const s of TRUE) {
      const r = verifySummaryAgainstGraph(s, report, graph);
      expect({ s, dropped: r.dropped }).toEqual({ s, dropped: [] });
      expect(r.summary).toEqual({ text: s, verified: true });
    }
  });

  it('keeps at most three sentences and returns null when none survive', () => {
    const r = verifySummaryAgainstGraph(TRUE.slice(0, 5).join(' '), report, graph);
    expect(splitSentences(r.summary!.text)).toHaveLength(3);
    expect(r.dropped.map((d) => d.reason)).toEqual([
      'more than three sentences',
      'more than three sentences',
    ]);
    expect(verifySummaryAgainstGraph('', report, graph).summary).toBeNull();
    expect(verifySummaryAgainstGraph(fakes[0]!.sentence, report, graph)).toMatchObject({
      summary: null,
      dropped: [{ reason: expect.stringMatching(/unknown name/) as unknown }],
    });
  });

  it('is deterministic', () => {
    const draft =
      fakes
        .slice(0, 20)
        .map((f) => f.sentence)
        .join(' ') +
      ' ' +
      TRUE[0];
    expect(verifySummaryAgainstGraph(draft, report, graph)).toEqual(
      verifySummaryAgainstGraph(draft, report, graph),
    );
  });

  it('splits on sentence ends, not on decimals or file extensions', () => {
    expect(splitSentences('Score 6.25 in src/a.ts today. Next one!  Last?')).toEqual([
      'Score 6.25 in src/a.ts today.',
      'Next one!',
      'Last?',
    ]);
  });
});
