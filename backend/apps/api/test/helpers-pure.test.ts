// Unit tests for the dashboard API's pure helpers (no I/O): cursors, ETags, week buckets, rates, problem bodies, the
// E11 graph filter, the E14/E16 gate and the E07 aggregations.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

import type { FastifyRequest } from 'fastify';
import { describe, expect, it } from 'vitest';

import {
  ERROR_STATUS,
  ProblemDetailsSchema,
  RepoSettingsPatchSchema,
  type Backtest,
  type ErrorCode,
  type GraphResponse,
} from '@ahal/contracts';
import type { PredictionStat } from '@ahal/db';

import { HttpProblem, problemBody } from '../src/problem.js';
import { filterGraph } from '../src/routes/v1/predictions.js';
import {
  dismissal,
  gateOf,
  TEST_SELECTION_RECALL_GATE,
  unresolvedRate,
} from '../src/routes/v1/repos.js';
import {
  cmp,
  decodeCursor,
  encodeCursor,
  etagMatches,
  etagOf,
  isoSeconds,
  monthStart,
  rate,
  weekStart,
  weeksBetween,
} from '../src/routes/v1/util.js';

const require = createRequire(import.meta.url);
const body = <T>(id: string, state: string): T =>
  (
    JSON.parse(
      readFileSync(require.resolve(`@ahal/contracts/mocks/${id}/${state}.json`), 'utf8'),
    ) as { body: T }
  ).body;

describe('cursors', () => {
  it('round-trips an object', () => {
    const c = encodeCursor({ createdAt: '2026-12-01T00:00:00Z', id: 'pr_1' });
    expect(c).toMatch(/^[\w-]+$/);
    expect(decodeCursor(c)).toEqual({ createdAt: '2026-12-01T00:00:00Z', id: 'pr_1' });
  });

  it.each([
    '%%%',
    Buffer.from('[1,2]').toString('base64url'),
    Buffer.from('7').toString('base64url'),
    '',
  ])('rejects %j with 422 validation_failed on cursor', (bad) => {
    try {
      decodeCursor(bad);
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(HttpProblem);
      const p = e as HttpProblem;
      expect(p.statusCode).toBe(422);
      expect(p.extras.errors).toEqual([{ path: 'cursor', message: 'Invalid cursor' }]);
    }
  });
});

describe('ETags', () => {
  it('are strong, stable and change with the value', () => {
    const a = etagOf({ x: 1 });
    expect(a).toMatch(/^"[\w-]{27}"$/);
    expect(etagOf({ x: 1 })).toBe(a);
    expect(etagOf({ x: 2 })).not.toBe(a);
    expect(etagOf('{"x":1}')).toBe(a);
  });

  it('match *, lists, weak tags and header arrays', () => {
    const t = etagOf('v');
    expect(etagMatches(undefined, t)).toBe(false);
    expect(etagMatches('', t)).toBe(false);
    expect(etagMatches(t, t)).toBe(true);
    expect(etagMatches('*', t)).toBe(true);
    expect(etagMatches(`"other", ${t}`, t)).toBe(true);
    expect(etagMatches(`W/${t}`, t)).toBe(true);
    expect(etagMatches(['"a"', t], t)).toBe(true);
    expect(etagMatches('"a", "b"', t)).toBe(false);
  });
});

describe('weeks and time', () => {
  it('starts weeks on Monday, UTC', () => {
    expect(weekStart(new Date('2026-12-07T00:00:00Z'))).toBe('2026-12-07'); // a Monday
    expect(weekStart(new Date('2026-12-13T23:59:59Z'))).toBe('2026-12-07'); // Sunday
    // 23:30 on Sunday in UTC-5 is Monday in UTC.
    expect(weekStart(new Date('2026-12-13T23:30:00-05:00'))).toBe('2026-12-14');
  });

  it('crosses a year boundary', () => {
    expect(weekStart(new Date('2027-01-01T12:00:00Z'))).toBe('2026-12-28');
    expect(
      weeksBetween(new Date('2026-12-24T00:00:00Z'), new Date('2027-01-12T00:00:00Z')),
    ).toEqual(['2026-12-21', '2026-12-28', '2027-01-04', '2027-01-11']);
    expect(
      weeksBetween(new Date('2027-01-12T00:00:00Z'), new Date('2027-01-12T00:00:00Z')),
    ).toEqual(['2027-01-11']);
  });

  it('formats seconds and month starts', () => {
    expect(isoSeconds(new Date('2026-12-01T10:20:30.456Z'))).toBe('2026-12-01T10:20:30Z');
    expect(monthStart(new Date('2026-12-31T23:59:59Z')).toISOString()).toBe(
      '2026-12-01T00:00:00.000Z',
    );
  });
});

describe('rates and ordering', () => {
  it('rounds to 4 decimals and is 0 over a zero denominator', () => {
    expect(rate(1, 3)).toBe(0.3333);
    expect(rate(2, 3)).toBe(0.6667);
    expect(rate(5, 0)).toBe(0);
    expect(rate(0, 0)).toBe(0);
  });

  it('compares by code point, not locale', () => {
    expect(['b', 'B', 'a', 'é'].sort(cmp)).toEqual(['B', 'a', 'b', 'é']);
    expect(cmp('x', 'x')).toBe(0);
  });
});

describe('problemBody (Contract.md §3)', () => {
  const request = {
    url: '/api/v1/repos/repo_1?x=1',
    id: '7d2c1a9e-3b4f-4c8d-9e0a-1b2c3d4e5f60',
  } as unknown as FastifyRequest;

  it.each(Object.keys(ERROR_STATUS) as ErrorCode[])(
    '%s conforms with its status and requestId',
    (code) => {
      const errors = [{ path: 'x', message: 'bad' }];
      const b = problemBody(
        request,
        code,
        'detail',
        code === 'validation_failed' ? { errors } : {},
      );
      expect(ProblemDetailsSchema.safeParse(b).success).toBe(true);
      expect(b).toMatchObject({
        type: `https://docs.ahal.dev/errors/${code}`,
        status: ERROR_STATUS[code],
        code,
        instance: '/api/v1/repos/repo_1',
        requestId: '7d2c1a9e-3b4f-4c8d-9e0a-1b2c3d4e5f60',
      });
      expect(new HttpProblem(code, 'd').statusCode).toBe(ERROR_STATUS[code]);
    },
  );

  it('carries errors[] on 422', () => {
    const b = problemBody(request, 'validation_failed', 'bad', {
      errors: [{ path: 'depth', message: 'too deep' }],
    });
    expect(b.status).toBe(422);
    expect(b.errors).toEqual([{ path: 'depth', message: 'too deep' }]);
  });
});

describe('filterGraph (E11)', () => {
  const graph = body<GraphResponse>('E11', 'small');

  it('returns the stored graph unfiltered', () => {
    const g = filterGraph(graph, { depth: 6, sources: null, limit: 500 });
    expect(g.nodes).toEqual(graph.nodes);
    expect(g.edges).toEqual(graph.edges);
    expect(g.totalNodes).toBe(graph.totalNodes);
    expect(g.truncated).toBe(graph.truncated);
  });

  it('keeps changed nodes and filters others by depth and source; edges go with their nodes', () => {
    const g = filterGraph(graph, { depth: 1, sources: ['STATIC'], limit: 500 });
    for (const n of g.nodes)
      expect(n.isChanged || (n.depth <= 1 && n.source === 'STATIC')).toBe(true);
    expect(g.nodes.filter((n) => n.isChanged)).toEqual(graph.nodes.filter((n) => n.isChanged));
    const ids = new Set(g.nodes.map((n) => n.id));
    for (const e of g.edges) expect(ids.has(e.source) && ids.has(e.target)).toBe(true);
    expect(g.totalNodes).toBe(g.nodes.length);
    expect(g.truncated).toBe(false);
  });

  it('prunes to the limit by lowest risk contribution, changed nodes first, in stored order', () => {
    const limit = Math.max(1, graph.nodes.filter((n) => n.isChanged).length);
    const g = filterGraph(graph, { depth: 6, sources: null, limit });
    expect(g.nodes).toHaveLength(limit);
    expect(g.nodes.every((n) => n.isChanged)).toBe(true);
    expect(g.truncated).toBe(true);
    expect(g.totalNodes).toBe(Math.max(graph.totalNodes, graph.nodes.length));
    const g2 = filterGraph(graph, { depth: 6, sources: null, limit: limit + 1 });
    const extra = g2.nodes.find((n) => !n.isChanged)!;
    const maxOther = Math.max(
      ...graph.nodes.filter((n) => !n.isChanged).map((n) => n.riskContribution),
    );
    expect(extra.riskContribution).toBe(maxOther);
    const order = graph.nodes.map((n) => n.id);
    const kept = g2.nodes.map((n) => order.indexOf(n.id));
    expect(kept).toEqual([...kept].sort((a, b) => a - b));
  });
});

describe('gateOf (E14/E16)', () => {
  const bt = body<{ backtest: Backtest }>('E14', 'default').backtest;

  it('needs a completed backtest with a test-selection result', () => {
    expect(gateOf(null)).toEqual({
      eligible: false,
      reason: 'No completed backtest yet (runs after backfill completes)',
      recall: null,
    });
    expect(gateOf({ ...bt, status: 'running' }).eligible).toBe(false);
    expect(gateOf({ ...bt, testSelection: null })).toMatchObject({
      eligible: false,
      reason: 'The completed backtest has no test-selection result',
    });
  });

  it(`is met at recall ≥ ${TEST_SELECTION_RECALL_GATE}, with the reason below it`, () => {
    const at = (recall: number) =>
      gateOf({ ...bt, testSelection: { ...bt.testSelection!, recall } });
    expect(at(0.95)).toEqual({ eligible: true, reason: null, recall: 0.95 });
    expect(at(1)).toMatchObject({ eligible: true });
    expect(at(0.949)).toEqual({
      eligible: false,
      reason: 'Test-selection recall 0.95 < 0.95',
      recall: 0.949,
    });
    expect(at(0.9).reason).toBe('Test-selection recall 0.90 < 0.95');
  });
});

describe('E07 aggregations', () => {
  const stat = (o: Partial<PredictionStat>): PredictionStat => ({
    createdAt: new Date('2026-12-01T00:00:00Z'),
    band: 'low',
    calibrated: false,
    shownItems: 0,
    dismissedItems: 0,
    unresolved: 0,
    resolvedEdges: 0,
    estMinutesSaved: null,
    ...o,
  });

  it('pools the UNRESOLVED rate over every call site', () => {
    expect(unresolvedRate([])).toBe(0);
    expect(
      unresolvedRate([
        stat({ unresolved: 1, resolvedEdges: 9 }),
        stat({ unresolved: 3, resolvedEdges: 7 }),
      ]),
    ).toBe(0.2);
  });

  it('reports the dismissal rate only from 20 shown items', () => {
    expect(dismissal([stat({ shownItems: 19, dismissedItems: 5 })])).toEqual({
      shown: 19,
      rate: null,
    });
    expect(
      dismissal([
        stat({ shownItems: 10, dismissedItems: 1 }),
        stat({ shownItems: 10, dismissedItems: 4 }),
      ]),
    ).toEqual({ shown: 20, rate: 0.25 });
  });
});

describe('RepoSettingsPatch rules (E16)', () => {
  const ok = (v: unknown) => RepoSettingsPatchSchema.safeParse(v).success;

  it('enforces the bounds', () => {
    expect(ok({ commentThreshold: 0 })).toBe(true);
    expect(ok({ commentThreshold: 100 })).toBe(true);
    expect(ok({ commentThreshold: 101 })).toBe(false);
    expect(ok({ commentThreshold: 30.5 })).toBe(false);
    expect(ok({ budget: { computeMinutesPerMonth: 59 } })).toBe(false);
    expect(ok({ budget: { computeMinutesPerMonth: 100_000 } })).toBe(true);
    expect(ok({ budget: { llmTokensPerMonth: 50_000_001 } })).toBe(false);
  });

  it('needs tokens > 0 for llmSummary and at least one change', () => {
    expect(ok({ llmSummary: true, budget: { llmTokensPerMonth: 0 } })).toBe(false);
    expect(ok({ llmSummary: true, budget: { llmTokensPerMonth: 1 } })).toBe(true);
    expect(ok({})).toBe(false);
    expect(ok({ budget: {} })).toBe(false);
  });

  it('rejects unknown and read-only fields', () => {
    expect(ok({ unknown: 1 })).toBe(false);
    expect(ok({ enforceTestSelectionEligible: true })).toBe(false);
    expect(ok({ usage: {} })).toBe(false);
    expect(ok({ repoId: 'repo_01JD8Y6Q3W' })).toBe(false);
    expect(ok({ budget: { other: 1 } })).toBe(false);
  });
});
