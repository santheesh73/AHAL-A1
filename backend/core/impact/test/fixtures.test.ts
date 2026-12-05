import { describe, expect, it, inject } from 'vitest';

import { createParser } from '@ahal/core-parser';

import { applyUnifiedPatch, fixtureCases, renderFixture } from '../src/index.js';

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

describe('golden fixtures', () => {
  it('has at least ten cases covering the required patterns', () => {
    expect(cases.length).toBeGreaterThanOrEqual(10);
    expect(cases.map((c) => c.name)).toEqual(
      expect.arrayContaining([
        'barrel-reexport',
        'default-export',
        'tsconfig-path-alias',
        'class-constructor-injection',
        'interface-dispatch',
        'react-prop-callback',
        'route-handler',
        'deleted-symbol',
        'renamed-file',
        'dynamic-import',
        'computed-call',
      ]),
    );
  });

  for (const c of cases) {
    it(`${c.name}: output matches expected.json byte for byte`, () => {
      expect(
        c.expected,
        `${c.name}/expected.json is missing; run pnpm fixtures:update`,
      ).not.toBeNull();
      expect(renderFixture(c, parser)).toBe(c.expected);
    });

    it(`${c.name}: is deterministic and its patch applies to repo/`, () => {
      expect(() => applyUnifiedPatch(c.repo, c.diff)).not.toThrow();
      expect(renderFixture(c, parser)).toBe(renderFixture(c, parser));
    });
  }
});
