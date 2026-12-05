// Unified diff parser (`git diff -M -U0`, also tolerant of context lines). Pure: text in, line ranges out.
// Paths are repo-relative; line numbers are 1-based and inclusive.

export type DiffStatus = 'added' | 'modified' | 'deleted' | 'renamed' | 'copied';

/** Inclusive 1-based line range. */
export type LineRange = readonly [start: number, end: number];

export interface DiffFile {
  /** Path after the change (the new path for renames and copies). */
  path: string;
  /** Path before the change (equals `path` unless renamed or copied). */
  oldPath: string;
  status: DiffStatus;
  /** Binary files carry no line information and never change symbols. */
  binary: boolean;
  /** Rename/copy similarity in percent, when git reported one. */
  similarity: number | null;
  /** New-side ranges of added or modified lines. */
  added: LineRange[];
  /** Old-side ranges of removed or modified lines. */
  removed: LineRange[];
  /**
   * New-side line numbers after which text was removed without replacement (0 = start of file): a deletion
   * has no lines left on the new side, only a position.
   */
  boundaries: number[];
}

const OCTAL = /\\([0-7]{3})/g;

/** Decodes a git C-quoted path (`"a/b\303\251.ts"`); unquoted paths pass through. */
export function unquotePath(raw: string): string {
  const text = raw.trim();
  if (!(text.startsWith('"') && text.endsWith('"') && text.length >= 2)) return text;
  const inner = text.slice(1, -1);
  const bytes: number[] = [];
  for (let i = 0; i < inner.length; i++) {
    const c = inner[i]!;
    if (c !== '\\') {
      bytes.push(...new TextEncoder().encode(c));
      continue;
    }
    const octal = OCTAL.exec(inner.slice(i, i + 4));
    OCTAL.lastIndex = 0;
    if (octal) {
      bytes.push(parseInt(octal[1]!, 8));
      i += 3;
      continue;
    }
    const next = inner[++i] ?? '';
    const map: Record<string, string> = { n: '\n', t: '\t', r: '\r', '"': '"', '\\': '\\' };
    bytes.push(...new TextEncoder().encode(map[next] ?? next));
  }
  return new TextDecoder().decode(new Uint8Array(bytes));
}

const stripPrefix = (path: string) => path.replace(/^[ab]\//, '');

/** Paths from a `diff --git a/x b/y` header line; splits an unquoted same-path header by length. */
function headerPaths(rest: string): { oldPath: string; path: string } | null {
  if (rest.startsWith('"') || rest.includes(' "')) {
    const parts = /^("(?:[^"\\]|\\.)*"|\S+) ("(?:[^"\\]|\\.)*"|\S+)$/.exec(rest);
    return parts
      ? { oldPath: stripPrefix(unquotePath(parts[1]!)), path: stripPrefix(unquotePath(parts[2]!)) }
      : null;
  }
  const n = (rest.length - 5) / 2;
  if (Number.isInteger(n) && n > 0) {
    const a = rest.slice(0, n + 2);
    const b = rest.slice(n + 3);
    if (
      a.startsWith('a/') &&
      b.startsWith('b/') &&
      a.slice(2) === b.slice(2) &&
      rest[n + 2] === ' '
    )
      return { oldPath: a.slice(2), path: b.slice(2) };
  }
  const m = /^a\/(.+?) b\/(.+)$/.exec(rest);
  return m ? { oldPath: m[1]!, path: m[2]! } : null;
}

const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

const mergeRanges = (lines: readonly number[]): LineRange[] => {
  const out: [number, number][] = [];
  for (const line of lines) {
    const last = out[out.length - 1];
    if (last && line === last[1] + 1) last[1] = line;
    else out.push([line, line]);
  }
  return out;
};

export function parseUnifiedDiff(text: string): DiffFile[] {
  const files: DiffFile[] = [];
  let cur: DiffFile | null = null;
  let addedLines: number[] = [];
  let removedLines: number[] = [];
  let oldRemaining = 0;
  let newRemaining = 0;
  let oldLine = 0;
  let newLine = 0;
  let runRemoved = 0;
  let runAdded = 0;

  const flushRun = () => {
    if (cur && runRemoved > 0 && runAdded === 0) cur.boundaries.push(Math.max(0, newLine - 1));
    runRemoved = 0;
    runAdded = 0;
  };
  const finishFile = () => {
    flushRun();
    if (!cur) return;
    cur.added = mergeRanges(addedLines);
    cur.removed = mergeRanges(removedLines);
    cur.boundaries = [...new Set(cur.boundaries)].sort((a, b) => a - b);
    addedLines = [];
    removedLines = [];
  };

  for (const rawLine of text.split('\n')) {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
    if (cur && (oldRemaining > 0 || newRemaining > 0)) {
      const c = line[0];
      if (c === '+') {
        addedLines.push(newLine++);
        newRemaining--;
        runAdded++;
        continue;
      }
      if (c === '-') {
        removedLines.push(oldLine++);
        oldRemaining--;
        runRemoved++;
        continue;
      }
      if (c === ' ' || line === '') {
        flushRun();
        oldLine++;
        newLine++;
        oldRemaining--;
        newRemaining--;
        continue;
      }
      if (c === '\\') continue; // "\ No newline at end of file"
    }
    if (line.startsWith('\\')) continue;
    if (line.startsWith('diff --git ')) {
      finishFile();
      oldRemaining = 0;
      newRemaining = 0;
      const paths = headerPaths(line.slice('diff --git '.length));
      cur = paths
        ? {
            path: paths.path,
            oldPath: paths.oldPath,
            status: 'modified',
            binary: false,
            similarity: null,
            added: [],
            removed: [],
            boundaries: [],
          }
        : null;
      if (cur) files.push(cur);
      continue;
    }
    if (!cur) continue;
    const hunk = HUNK.exec(line);
    if (hunk) {
      flushRun();
      oldLine = Number(hunk[1]);
      oldRemaining = Number(hunk[2] ?? 1);
      newLine = Number(hunk[3]);
      newRemaining = Number(hunk[4] ?? 1);
      // A zero-length old side is positioned *after* the given line; a zero-length new side likewise.
      if (oldRemaining === 0) oldLine += 1;
      if (newRemaining === 0) newLine += 1;
      continue;
    }
    if (line.startsWith('new file mode')) cur.status = 'added';
    else if (line.startsWith('deleted file mode')) cur.status = 'deleted';
    else if (line.startsWith('similarity index '))
      cur.similarity = Number.parseInt(line.slice('similarity index '.length), 10);
    else if (line.startsWith('rename from ')) {
      cur.status = 'renamed';
      cur.oldPath = unquotePath(line.slice('rename from '.length));
    } else if (line.startsWith('rename to '))
      cur.path = unquotePath(line.slice('rename to '.length));
    else if (line.startsWith('copy from ')) {
      cur.status = 'copied';
      cur.oldPath = unquotePath(line.slice('copy from '.length));
    } else if (line.startsWith('copy to ')) cur.path = unquotePath(line.slice('copy to '.length));
    else if (line.startsWith('Binary files ') || line.startsWith('GIT binary patch'))
      cur.binary = true;
    else if (line.startsWith('--- ') || line.startsWith('+++ ')) {
      const target = unquotePath(line.slice(4).replace(/\t.*$/, ''));
      if (target === '/dev/null') cur.status = line.startsWith('--- ') ? 'added' : 'deleted';
      else if (line.startsWith('+++ ') && cur.status !== 'renamed' && cur.status !== 'copied')
        cur.path = stripPrefix(target);
    }
  }
  finishFile();
  return files;
}

/** Total number of added plus removed lines (for reporting). */
export const changedLineCount = (files: readonly DiffFile[]): number =>
  files.reduce(
    (n, f) => n + [...f.added, ...f.removed].reduce((m, [a, b]) => m + (b - a + 1), 0),
    0,
  );
