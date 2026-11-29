import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  assignSymbolIds,
  fileSymbolId,
  formatSymbolId,
  parseSymbolId,
  type DeclKind,
} from '../src/index.js';

const KINDS: DeclKind[] = [
  'function',
  'method',
  'class',
  'interface',
  'type',
  'enum',
  'variable',
  'property',
  'namespace',
];
const ident = fc.stringMatching(/^[A-Za-z_$][A-Za-z0-9_$]{0,8}$/);
const qname = fc.array(ident, { minLength: 1, maxLength: 3 }).map((xs) => xs.join('.'));
const path = fc
  .array(fc.stringMatching(/^[a-z][a-z0-9-]{0,6}$/), { minLength: 1, maxLength: 3 })
  .map((xs) => `${xs.join('/')}.ts`);

describe('symbol IDs', () => {
  it('formats and parses the scheme', () => {
    expect(
      formatSymbolId({ path: 'src/a.ts', qualifiedName: 'A.b', kind: null, ordinal: null }),
    ).toBe('src/a.ts#A.b');
    expect(
      formatSymbolId({ path: 'src/a.ts', qualifiedName: 'X', kind: 'interface', ordinal: 2 }),
    ).toBe('src/a.ts#X:interface~2');
    expect(fileSymbolId('src/a.ts')).toBe('src/a.ts');
    expect(parseSymbolId('src/a.ts#X:interface~2')).toEqual({
      path: 'src/a.ts',
      qualifiedName: 'X',
      kind: 'interface',
      ordinal: 2,
    });
    expect(parseSymbolId('src/a.ts')).toEqual({
      path: 'src/a.ts',
      qualifiedName: null,
      kind: null,
      ordinal: null,
    });
    expect(() => parseSymbolId('#x')).toThrow(/invalid symbol id/);
  });

  it('round-trips (property)', () => {
    fc.assert(
      fc.property(
        path,
        qname,
        fc.option(fc.constantFrom(...KINDS), { nil: null }),
        fc.option(fc.integer({ min: 2, max: 9 }), { nil: null }),
        (p, q, k, o) => {
          const id = formatSymbolId({ path: p, qualifiedName: q, kind: k, ordinal: o });
          expect(parseSymbolId(id)).toEqual({ path: p, qualifiedName: q, kind: k, ordinal: o });
        },
      ),
    );
  });

  it('adds :kind only on cross-kind collisions and ~n only on same-kind duplicates', () => {
    expect(
      assignSymbolIds('a.ts', [
        { qualifiedName: 'X', kind: 'interface' },
        { qualifiedName: 'X', kind: 'variable' },
        { qualifiedName: 'f', kind: 'function' },
        { qualifiedName: 'f', kind: 'function' },
      ]),
    ).toEqual(['a.ts#X:interface', 'a.ts#X:variable', 'a.ts#f', 'a.ts#f~2']);
  });

  it('is unique and deterministic for any declaration list (property)', () => {
    fc.assert(
      fc.property(
        path,
        fc.array(fc.record({ qualifiedName: qname, kind: fc.constantFrom(...KINDS) }), {
          maxLength: 30,
        }),
        (p, decls) => {
          const ids = assignSymbolIds(p, decls);
          expect(new Set(ids).size).toBe(ids.length);
          expect(assignSymbolIds(p, decls)).toEqual(ids);
        },
      ),
    );
  });
});
