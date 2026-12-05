import { describe, expect, it, inject } from 'vitest';

import { canonicalJson } from '@ahal/core-graph';
import { createParser } from '@ahal/core-parser';

import {
  applyUnifiedPatch,
  changedSets,
  fixtureCases,
  graphOfSources,
  parseUnifiedDiff,
  refreshSnapshot,
  renderFixture,
} from '../src/index.js';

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

describe('hybrid refresh', () => {
  it.each(cases.map((c) => [c.name, c] as const))(
    '%s: splicing the changed files onto the base equals a full parse of the head',
    (_, c) => {
      const headTree = applyUnifiedPatch(c.repo, c.diff);
      const files = (t: Record<string, string>) =>
        Object.entries(t)
          .map(([path, text]) => ({ path, text }))
          .sort((a, b) => (a.path < b.path ? -1 : 1));
      const base = graphOfSources('base', files(c.repo), parser, c.config);
      const full = graphOfSources('head', files(headTree), parser, c.config);
      const spliced = refreshSnapshot({
        base,
        files: files(headTree),
        sets: changedSets(parseUnifiedDiff(c.diff)),
        commitSha: 'head',
        parser,
        resolution: c.config,
      });
      expect(canonicalJson(spliced.symbols)).toBe(canonicalJson(full.symbols));
      // An unchanged file that referenced a deleted symbol keeps its edge to it in the base-derived graph (it
      // dangles and is never traversed); a full parse of the head reports the same reference as UNRESOLVED.
      const ids = new Set(spliced.symbols.map((s) => s.id));
      const where = (e: { src: string; kind: string; line: number }) =>
        `${e.src}|${e.kind}|${e.line}`;
      const dangling = spliced.edges.filter((e) => e.dst !== null && !ids.has(e.dst));
      const danglingKeys = new Set(dangling.map(where));
      const fullUnresolved = full.edges.filter(
        (e) => e.resolution === 'UNRESOLVED' && danglingKeys.has(where(e)),
      );
      expect(new Set(fullUnresolved.map(where))).toEqual(danglingKeys);
      expect(canonicalJson(spliced.edges.filter((e) => !dangling.includes(e)))).toBe(
        canonicalJson(full.edges.filter((e) => !fullUnresolved.includes(e))),
      );
    },
  );
});

describe('hybrid refresh on a class hierarchy', () => {
  const REPO = 'export interface Repo {\n  find(id: string): string;\n}\n';
  const SQL =
    "import { Repo } from './repo';\nexport class SqlRepo implements Repo {\n  find(id: string) {\n    return id;\n  }\n}\n";
  const MEM =
    "import { Repo } from './repo';\nexport class MemRepo implements Repo {\n  find(id: string) {\n    return id;\n  }\n}\n";
  const toFiles = (t: Record<string, string>) =>
    Object.entries(t)
      .map(([path, text]) => ({ path, text }))
      .sort((a, b) => (a.path < b.path ? -1 : 1));

  function check(base: Record<string, string>, head: Record<string, string>, changed: string[]) {
    const baseGraph = graphOfSources('base', toFiles(base), parser);
    const full = graphOfSources('head', toFiles(head), parser);
    const spliced = refreshSnapshot({
      base: baseGraph,
      files: toFiles(head),
      sets: { changed, removed: [] },
      commitSha: 'head',
      parser,
    });
    expect(canonicalJson(spliced)).toBe(canonicalJson(full));
    return full;
  }

  const base = { 'src/repo.ts': REPO, 'src/sql.ts': SQL, 'src/mem.ts': MEM };

  it('keeps every implementer when only the interface file changes', () => {
    const full = check(base, { ...base, 'src/repo.ts': `// header\n${REPO}` }, ['src/repo.ts']);
    expect(full.edges.filter((e) => e.src.startsWith('src/repo.ts#Repo.find'))).toHaveLength(2);
  });

  it('drops the dispatch edges of a class that stops implementing the interface', () => {
    const full = check(base, { ...base, 'src/sql.ts': SQL.replace(' implements Repo', '') }, [
      'src/sql.ts',
    ]);
    expect(full.edges.filter((e) => e.src === 'src/repo.ts#Repo.find')).toHaveLength(1);
  });

  it('moves the evidence line when the implementation shifts', () => {
    const full = check(base, { ...base, 'src/sql.ts': `// shifted\n${SQL}` }, ['src/sql.ts']);
    expect(
      full.edges.filter((e) => e.dst === 'src/sql.ts#SqlRepo.find').map((e) => e.line),
    ).toEqual([4]);
  });
});
