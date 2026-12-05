import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { changedLineCount, parseUnifiedDiff, unquotePath } from '../src/index.js';

const patch = (...lines: string[]) => `${lines.join('\n')}\n`;

describe('parseUnifiedDiff', () => {
  it('reads -U0 hunks as new-side added and old-side removed ranges', () => {
    const [f] = parseUnifiedDiff(
      patch(
        'diff --git a/src/a.ts b/src/a.ts',
        'index 111..222 100644',
        '--- a/src/a.ts',
        '+++ b/src/a.ts',
        '@@ -3,2 +3,3 @@ function x() {',
        '-old1',
        '-old2',
        '+new1',
        '+new2',
        '+new3',
        '@@ -10 +11 @@',
        '-x',
        '+y',
      ),
    );
    expect(f).toMatchObject({
      path: 'src/a.ts',
      oldPath: 'src/a.ts',
      status: 'modified',
      binary: false,
      added: [
        [3, 5],
        [11, 11],
      ],
      removed: [
        [3, 4],
        [10, 10],
      ],
      boundaries: [],
    });
  });

  it('records pure deletions as boundaries and pure additions without a removed range', () => {
    const [f] = parseUnifiedDiff(
      patch(
        'diff --git a/a.ts b/a.ts',
        '--- a/a.ts',
        '+++ b/a.ts',
        '@@ -1 +0,0 @@',
        '-first',
        '@@ -5,2 +4,0 @@',
        '-gone1',
        '-gone2',
        '@@ -9,0 +8,2 @@',
        '+add1',
        '+add2',
      ),
    );
    expect(f!.removed).toEqual([
      [1, 1],
      [5, 6],
    ]);
    expect(f!.added).toEqual([[8, 9]]);
    expect(f!.boundaries).toEqual([0, 4]);
  });

  it('handles added, deleted, renamed and copied files and ignores "No newline" markers', () => {
    const files = parseUnifiedDiff(
      patch(
        'diff --git a/new.ts b/new.ts',
        'new file mode 100644',
        '--- /dev/null',
        '+++ b/new.ts',
        '@@ -0,0 +1,2 @@',
        '+a',
        '+b',
        '\\ No newline at end of file',
        'diff --git a/old.ts b/old.ts',
        'deleted file mode 100644',
        '--- a/old.ts',
        '+++ /dev/null',
        '@@ -1,3 +0,0 @@',
        '-a',
        '-b',
        '-c',
        'diff --git a/src/x.ts b/lib/x.ts',
        'similarity index 91%',
        'rename from src/x.ts',
        'rename to lib/x.ts',
        '--- a/src/x.ts',
        '+++ b/lib/x.ts',
        '@@ -2 +2 @@',
        '-one',
        '+two',
        'diff --git a/p.ts b/q.ts',
        'similarity index 100%',
        'copy from p.ts',
        'copy to q.ts',
      ),
    );
    expect(files.map((f) => [f.status, f.oldPath, f.path, f.similarity])).toEqual([
      ['added', 'new.ts', 'new.ts', null],
      ['deleted', 'old.ts', 'old.ts', null],
      ['renamed', 'src/x.ts', 'lib/x.ts', 91],
      ['copied', 'p.ts', 'q.ts', 100],
    ]);
    expect(files[0]!.added).toEqual([[1, 2]]);
    expect(files[1]!.removed).toEqual([[1, 3]]);
    expect(files[2]).toMatchObject({ added: [[2, 2]], removed: [[2, 2]] });
  });

  it('skips binary files and keeps mode-only changes free of ranges', () => {
    const files = parseUnifiedDiff(
      patch(
        'diff --git a/logo.png b/logo.png',
        'index 1..2 100644',
        'Binary files a/logo.png and b/logo.png differ',
        'diff --git a/run.sh b/run.sh',
        'old mode 100644',
        'new mode 100755',
        'diff --git a/blob.bin b/blob.bin',
        'GIT binary patch',
        'literal 10',
      ),
    );
    expect(files.map((f) => [f.path, f.binary, f.added.length, f.removed.length])).toEqual([
      ['logo.png', true, 0, 0],
      ['run.sh', false, 0, 0],
      ['blob.bin', true, 0, 0],
    ]);
  });

  it('decodes quoted paths and paths with spaces', () => {
    const files = parseUnifiedDiff(
      patch(
        'diff --git "a/caf\\303\\251 x.ts" "b/caf\\303\\251 x.ts"',
        '--- "a/caf\\303\\251 x.ts"',
        '+++ "b/caf\\303\\251 x.ts"',
        '@@ -1 +1 @@',
        '-a',
        '+b',
        'diff --git a/my file.ts b/my file.ts',
        '@@ -1 +1 @@',
        '-a',
        '+b',
      ),
    );
    expect(files.map((f) => f.path)).toEqual(['café x.ts', 'my file.ts']);
    expect(unquotePath('"a\\tb\\"c\\\\"')).toBe('a\tb"c\\');
    expect(unquotePath('plain')).toBe('plain');
  });

  it('does not mistake removed lines that look like headers for headers', () => {
    const [f] = parseUnifiedDiff(
      patch(
        'diff --git a/a.md b/a.md',
        '--- a/a.md',
        '+++ b/a.md',
        '@@ -1,2 +1,2 @@',
        '--- not a header',
        '-- also not',
        '+++ plus plus',
        '++ more',
      ),
    );
    expect(f!.removed).toEqual([[1, 2]]);
    expect(f!.added).toEqual([[1, 2]]);
    expect(f!.path).toBe('a.md');
  });

  it('computes exact ranges when the diff has context lines', () => {
    const [f] = parseUnifiedDiff(
      patch(
        'diff --git a/a.ts b/a.ts',
        '--- a/a.ts',
        '+++ b/a.ts',
        '@@ -2,5 +2,5 @@',
        ' ctx',
        ' ctx',
        '-old',
        '+new',
        ' ctx',
        ' ctx',
      ),
    );
    expect(f).toMatchObject({ added: [[4, 4]], removed: [[4, 4]] });
  });

  it('returns nothing for empty input and counts changed lines', () => {
    expect(parseUnifiedDiff('')).toEqual([]);
    expect(
      changedLineCount(
        parseUnifiedDiff(patch('diff --git a/a b/a', '@@ -1,2 +1 @@', '-x', '-y', '+z')),
      ),
    ).toBe(3);
  });

  it('round-trips generated non-overlapping hunks', () => {
    const hunks = fc
      .array(
        fc.record({
          gap: fc.integer({ min: 1, max: 20 }),
          oldLen: fc.integer({ min: 0, max: 6 }),
          newLen: fc.integer({ min: 0, max: 6 }),
        }),
        { minLength: 1, maxLength: 8 },
      )
      .filter((hs) => hs.every((h) => h.oldLen + h.newLen > 0));
    fc.assert(
      fc.property(hunks, (hs) => {
        const lines = ['diff --git a/f.ts b/f.ts', '--- a/f.ts', '+++ b/f.ts'];
        let oldCursor = 1;
        let newCursor = 1;
        const expectedAdded: number[] = [];
        const expectedRemoved: number[] = [];
        for (const h of hs) {
          oldCursor += h.gap;
          newCursor += h.gap;
          const oldStart = h.oldLen === 0 ? oldCursor - 1 : oldCursor;
          const newStart = h.newLen === 0 ? newCursor - 1 : newCursor;
          lines.push(`@@ -${oldStart},${h.oldLen} +${newStart},${h.newLen} @@`);
          for (let i = 0; i < h.oldLen; i++) {
            lines.push(`-o${i}`);
            expectedRemoved.push(oldCursor + i);
          }
          for (let i = 0; i < h.newLen; i++) {
            lines.push(`+n${i}`);
            expectedAdded.push(newCursor + i);
          }
          oldCursor += h.oldLen;
          newCursor += h.newLen;
        }
        const [f] = parseUnifiedDiff(patch(...lines));
        const expand = (ranges: readonly (readonly [number, number])[]) =>
          ranges.flatMap(([a, b]) => Array.from({ length: b - a + 1 }, (_, i) => a + i));
        expect(expand(f!.added)).toEqual(expectedAdded);
        expect(expand(f!.removed)).toEqual(expectedRemoved);
      }),
    );
  });
});
