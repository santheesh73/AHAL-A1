import { describe, expect, it, inject } from 'vitest';

import { fixtureCases } from '@ahal/core-impact';
import { createParser } from '@ahal/core-parser';

import { renderReportFixture, reportOfFixture } from '../src/index.js';

declare module 'vitest' {
  export interface ProvidedContext {
    runtimeWasm: string;
    typescriptWasm: string;
    tsxWasm: string;
    fixtures: string;
  }
}

const bytes = (key: 'runtimeWasm' | 'typescriptWasm' | 'tsxWasm') =>
  new Uint8Array(Buffer.from(inject(key), 'base64'));

const tree = JSON.parse(inject('fixtures')) as Record<string, string>;
const cases = fixtureCases(tree);
const parser = await createParser({
  runtime: bytes('runtimeWasm'),
  typescript: bytes('typescriptWasm'),
  tsx: bytes('tsxWasm'),
});

describe('golden report fixtures', () => {
  it('covers the B2 cases plus test selection, narrowing and history', () => {
    expect(cases.length).toBeGreaterThanOrEqual(15);
    expect(cases.map((c) => c.name)).toEqual(
      expect.arrayContaining(['test-selection-vitest', 'jest-turbo-narrowing', 'history-partners']),
    );
  });

  for (const c of cases) {
    it(`${c.name}: report matches expected-report.json byte for byte`, () => {
      const expected = tree[`${c.name}/expected-report.json`];
      expect(
        expected,
        `${c.name}/expected-report.json is missing; run pnpm fixtures:update`,
      ).toBeDefined();
      expect(renderReportFixture(c, parser)).toBe(expected);
    });

    it(`${c.name}: contributions sum to the score and the build is deterministic`, () => {
      const a = reportOfFixture(c, parser);
      expect(a.report.risk.terms.reduce((s, t) => s + t.contribution, 0)).toBe(a.report.risk.score);
      expect(a.report.risk.terms).toHaveLength(7);
      expect(JSON.stringify(reportOfFixture(c, parser))).toBe(JSON.stringify(a));
    });
  }
});
