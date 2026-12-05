import { describe, expect, it } from 'vitest';

import { applyUnifiedPatch } from '../src/index.js';

const patch = (...lines: string[]) => `${lines.join('\n')}\n`;

describe('applyUnifiedPatch', () => {
  it('applies -U0 hunks, additions, deletions and renames', () => {
    const base = { 'a.ts': 'one\ntwo\nthree\nfour\n', 'old.ts': 'x\n', 'gone.ts': 'bye\n' };
    const head = applyUnifiedPatch(
      base,
      patch(
        'diff --git a/a.ts b/a.ts',
        '--- a/a.ts',
        '+++ b/a.ts',
        '@@ -2 +2,2 @@',
        '-two',
        '+TWO',
        '+two-b',
        '@@ -4,0 +5 @@',
        '+five',
        'diff --git a/new.ts b/new.ts',
        'new file mode 100644',
        '--- /dev/null',
        '+++ b/new.ts',
        '@@ -0,0 +1,2 @@',
        '+n1',
        '+n2',
        'diff --git a/gone.ts b/gone.ts',
        'deleted file mode 100644',
        '--- a/gone.ts',
        '+++ /dev/null',
        '@@ -1 +0,0 @@',
        '-bye',
        'diff --git a/old.ts b/lib/old.ts',
        'similarity index 100%',
        'rename from old.ts',
        'rename to lib/old.ts',
      ),
    );
    expect(head).toEqual({
      'a.ts': 'one\nTWO\ntwo-b\nthree\nfour\nfive\n',
      'new.ts': 'n1\nn2\n',
      'lib/old.ts': 'x\n',
    });
  });

  it('applies hunks that carry context lines', () => {
    expect(
      applyUnifiedPatch(
        { 'a.ts': 'a\nb\nc\nd\n' },
        patch(
          'diff --git a/a.ts b/a.ts',
          '--- a/a.ts',
          '+++ b/a.ts',
          '@@ -2,3 +2,3 @@',
          ' b',
          '-c',
          '+C',
          ' d',
        ),
      ),
    ).toEqual({ 'a.ts': 'a\nb\nC\nd\n' });
  });

  it('rejects hunks that do not match, missing files, binary patches and newline markers', () => {
    const bad = patch('diff --git a/a.ts b/a.ts', '@@ -1 +1 @@', '-nope', '+x');
    expect(() => applyUnifiedPatch({ 'a.ts': 'yes\n' }, bad)).toThrow(/does not apply/);
    expect(() => applyUnifiedPatch({}, bad)).toThrow(/missing file/);
    expect(() =>
      applyUnifiedPatch({}, patch('diff --git a/x b/x', 'deleted file mode 100644')),
    ).toThrow(/missing file/);
    expect(() =>
      applyUnifiedPatch(
        { x: 'a\n' },
        patch('diff --git a/x b/x', 'Binary files a/x and b/x differ'),
      ),
    ).toThrow(/binary/);
    expect(() =>
      applyUnifiedPatch(
        { x: 'a\n' },
        patch('diff --git a/x b/x', '@@ -1 +1 @@', '-a', '\\ No newline at end of file', '+b'),
      ),
    ).toThrow(/No newline/);
  });
});
