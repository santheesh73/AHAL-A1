import { describe, expect, it } from 'vitest';

import {
  decodeScipIndex,
  isLocalSymbol,
  scipDescriptorName,
  scipDescriptorPath,
  scipPackage,
} from '../src/index.js';
import { scipBytes, sym } from './scip-fixture.js';

describe('decodeScipIndex', () => {
  const g = sym('app', 'src/`a.ts`', 'helper().');
  const scip = decodeScipIndex(
    scipBytes({
      'src/a.ts': [
        { range: [0, 16, 22], symbol: g, definition: true },
        { range: [1, 6, 7], symbol: 'local 3', definition: true },
        { range: [2, 0, 1], symbol: 'local 3' },
      ],
      'src/b.ts': [
        { range: [4, 2, 8], symbol: g },
        { range: [4, 2, 8], symbol: 'scip-typescript npm react 18.0.0 `index.d.ts`/useState().' },
        { range: [5, 0, 3], symbol: '' },
      ],
    }),
  );

  it('indexes occurrences by position', () => {
    expect(scip.documentCount).toBe(2);
    expect(scip.hasDocument('src/a.ts')).toBe(true);
    expect(scip.hasDocument('src/c.ts')).toBe(false);
    expect(scip.symbolAt('src/b.ts', { line: 4, col: 2 })).toBe(g);
    expect(scip.symbolAt('src/b.ts', { line: 5, col: 0 })).toBeNull();
    expect(scip.symbolAt('src/z.ts', { line: 0, col: 0 })).toBeNull();
  });

  it('finds in-repo definitions, scoping locals to their document', () => {
    expect(scip.definitionOf(g, 'src/b.ts')).toEqual({
      path: 'src/a.ts',
      at: { line: 0, col: 16 },
    });
    expect(scip.definitionOf('local 3', 'src/a.ts')).toEqual({
      path: 'src/a.ts',
      at: { line: 1, col: 6 },
    });
    expect(scip.definitionOf('local 3', 'src/b.ts')).toBeNull();
    expect(
      scip.definitionOf('scip-typescript npm react 18.0.0 `index.d.ts`/useState().', 'src/b.ts'),
    ).toBeNull();
    expect(isLocalSymbol('local 3')).toBe(true);
  });

  it('derives readable names from descriptors', () => {
    expect(
      scipDescriptorName('scip-typescript npm app 1.0.0 src/`router.ts`/createRouter().'),
    ).toBe('createRouter');
    expect(scipDescriptorName('scip-typescript npm app 1.0.0 src/`a.ts`/Foo#bar(+1).')).toBe(
      'Foo.bar',
    );
    expect(scipDescriptorName('scip-typescript npm app 1.0.0 src/`a.ts`/api.users.list.')).toBe(
      'api.users.list',
    );
    expect(scipDescriptorName('scip-typescript npm app 1.0.0 src/`a.ts`/Foo#[T]')).toBe('Foo');
    expect(scipDescriptorName('local 3')).toBe('local 3');
  });

  it('extracts the package and in-package file of a global symbol', () => {
    const s =
      'scip-typescript npm @trpc/server 11.32.2 src/unstable-core-do-not-import/`router.ts`/createRouter().';
    expect(scipPackage(s)).toBe('@trpc/server');
    expect(scipDescriptorPath(s)).toBe('src/unstable-core-do-not-import/router.ts');
    expect(scipDescriptorPath('scip-typescript npm react 18.0.0 `index.d.ts`/useState().')).toBe(
      'index.d.ts',
    );
    expect(scipDescriptorPath('scip-typescript npm app 1.0.0 `src`/`a b.tsx`/X#')).toBe(
      'src/a b.tsx',
    );
    expect(scipDescriptorPath('scip-typescript npm app 1.0.0 Foo#')).toBeNull();
    expect(scipPackage('local 1')).toBeNull();
    expect(scipPackage('bad')).toBeNull();
    expect(scipDescriptorPath('local 1')).toBeNull();
  });
});
