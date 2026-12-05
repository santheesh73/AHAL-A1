// Applies a unified diff to an in-memory file map (golden fixtures: repo/ + diff.patch → head tree).
// Strict: a hunk whose removed or context lines do not match throws. Text files that end with a newline only.
import { unquotePath } from './diff.js';

export type FileMap = Readonly<Record<string, string>>;

interface Hunk {
  oldStart: number;
  oldLen: number;
  lines: string[];
}

interface FilePatch {
  oldPath: string;
  path: string;
  status: 'added' | 'deleted' | 'modified';
  hunks: Hunk[];
}

const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

function parsePatch(text: string): FilePatch[] {
  const out: FilePatch[] = [];
  let cur: FilePatch | null = null;
  let hunk: Hunk | null = null;
  let oldLeft = 0;
  let newLeft = 0;
  for (const raw of text.split('\n')) {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    if (hunk && (oldLeft > 0 || newLeft > 0)) {
      if (line.startsWith('\\'))
        throw new Error('patch uses "\\ No newline", which is unsupported');
      hunk.lines.push(line);
      if (line[0] === '+') newLeft -= 1;
      else if (line[0] === '-') oldLeft -= 1;
      else {
        oldLeft -= 1;
        newLeft -= 1;
      }
      continue;
    }
    if (line.startsWith('diff --git ')) {
      const m = /^diff --git (?:"?a\/)?(.+?)"? "?b\/(.+?)"?$/.exec(line);
      cur = {
        oldPath: m?.[1] ?? '',
        path: m?.[2] ?? '',
        status: 'modified',
        hunks: [],
      };
      out.push(cur);
      hunk = null;
      continue;
    }
    if (!cur) continue;
    const h = HUNK.exec(line);
    if (h) {
      hunk = { oldStart: Number(h[1]), oldLen: Number(h[2] ?? 1), lines: [] };
      oldLeft = hunk.oldLen;
      newLeft = Number(h[4] ?? 1);
      cur.hunks.push(hunk);
      continue;
    }
    if (line.startsWith('new file mode')) cur.status = 'added';
    else if (line.startsWith('deleted file mode')) cur.status = 'deleted';
    else if (line.startsWith('rename from ')) cur.oldPath = unquotePath(line.slice(12));
    else if (line.startsWith('rename to ')) cur.path = unquotePath(line.slice(10));
    else if (line.startsWith('Binary files ') || line.startsWith('GIT binary patch'))
      throw new Error('binary patches are unsupported');
  }
  return out;
}

export function applyUnifiedPatch(files: FileMap, patchText: string): Record<string, string> {
  const result: Record<string, string> = { ...files };
  for (const p of parsePatch(patchText)) {
    if (p.status === 'deleted') {
      if (!(p.oldPath in result)) throw new Error(`cannot delete missing file ${p.oldPath}`);
      delete result[p.oldPath];
      continue;
    }
    const original = p.status === 'added' ? '' : result[p.oldPath];
    if (original === undefined) throw new Error(`patch targets missing file ${p.oldPath}`);
    const lines = original === '' ? [] : original.replace(/\n$/, '').split('\n');
    let offset = 0;
    for (const hunk of p.hunks) {
      const removed = hunk.lines.filter((l) => l[0] === '-' || l[0] === ' ' || l === '');
      const at = (hunk.oldLen === 0 ? hunk.oldStart : hunk.oldStart - 1) + offset;
      const replacement = hunk.lines
        .filter((l) => l[0] === '+' || l[0] === ' ' || l === '')
        .map((l) => (l === '' ? '' : l.slice(1)));
      const expected = removed.map((l) => (l === '' ? '' : l.slice(1)));
      if (lines.slice(at, at + expected.length).join('\n') !== expected.join('\n'))
        throw new Error(`hunk does not apply to ${p.oldPath} at line ${at + 1}`);
      lines.splice(at, expected.length, ...replacement);
      offset += replacement.length - expected.length;
    }
    delete result[p.oldPath];
    result[p.path] = lines.length === 0 ? '' : `${lines.join('\n')}\n`;
  }
  return result;
}
