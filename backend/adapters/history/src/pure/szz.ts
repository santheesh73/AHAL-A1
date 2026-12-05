// SZZ (pure parts): which lines of a fix to blame, blame output parsing, candidate filtering.
// The I/O layer runs `git diff -U0 -w <fix>^ <fix>` and `git blame --porcelain -w -M -C <fix>^ -L … -- <file>`.
import type { FixClass } from './fixes.js';
import { compareLinks, type BugLink } from './links.js';

export interface RemovedLine {
  /** Line number in the parent (`<fix>^`). */
  line: number;
  /** In memory only. */
  text: string;
}

/** Undoes git's C-style path quoting (`"a/\303\251\"q.ts"`) and the tab git appends to names with spaces. */
export function unquoteGitPath(raw: string): string {
  const p = raw.endsWith('\t') ? raw.slice(0, -1) : raw;
  if (!p.startsWith('"') || !p.endsWith('"') || p.length < 2) return p;
  const bytes: number[] = [];
  const body = p.slice(1, -1);
  const simple: Record<string, number> = {
    n: 10,
    t: 9,
    r: 13,
    b: 8,
    f: 12,
    v: 11,
    a: 7,
    '"': 34,
    '\\': 92,
  };
  for (let i = 0; i < body.length; i++) {
    const ch = body[i]!;
    if (ch !== '\\') {
      bytes.push(...Buffer.from(ch, 'utf8'));
      continue;
    }
    const next = body[i + 1] ?? '';
    const oct = /^[0-7]{3}/.exec(body.slice(i + 1, i + 4));
    if (oct) {
      bytes.push(parseInt(oct[0], 8));
      i += 3;
    } else {
      bytes.push(simple[next] ?? next.charCodeAt(0));
      i += 1;
    }
  }
  return Buffer.from(bytes).toString('utf8');
}

/** Old-side lines removed or modified by a `git diff -U0` (all files), keyed by the parent-side path. */
export function removedLines(diff: string): Map<string, RemovedLine[]> {
  const out = new Map<string, RemovedLine[]>();
  let path: string | null = null;
  let oldLine = 0;
  let inHunk = false;
  for (const raw of diff.split('\n')) {
    if (raw.startsWith('diff --git ')) {
      path = null;
      inHunk = false;
      continue;
    }
    if (!inHunk && raw.startsWith('--- ')) {
      const p = unquoteGitPath(raw.slice(4));
      path = p === '/dev/null' ? null : p.replace(/^a\//, '');
      continue;
    }
    if (!inHunk && raw.startsWith('+++ ')) continue;
    const hunk = /^@@ -(\d+)(?:,\d+)? \+\d+(?:,\d+)? @@/.exec(raw);
    if (hunk) {
      oldLine = Number(hunk[1]);
      inHunk = true;
      continue;
    }
    if (!inHunk || path === null) continue;
    if (raw.startsWith('-')) {
      const list = out.get(path) ?? [];
      list.push({ line: oldLine, text: raw.slice(1) });
      out.set(path, list);
      oldLine += 1;
    } else if (raw.startsWith(' ')) oldLine += 1;
    else if (raw.startsWith('diff ') || raw.startsWith('index ')) inHunk = false;
  }
  return out;
}

const C_LIKE =
  /\.(?:[cm]?[jt]sx?|java|kt|kts|scala|go|rs|c|cc|cpp|h|hpp|cs|swift|dart|php|css|scss|less)$/i;
const HASH_LIKE =
  /\.(?:py|rb|sh|bash|zsh|ya?ml|toml|r|pl|ps1|dockerfile)$|(?:^|\/)(?:Dockerfile|Makefile)$/i;

/** Blank lines and comment-only lines carry no behaviour: blaming them would point at the wrong commit. */
export function isIgnorableLine(path: string, text: string): boolean {
  const t = text.trim();
  if (t === '' || /^[{}()[\];,]*$/.test(t)) return true;
  if (C_LIKE.test(path)) return /^(?:\/\/|\/\*|\*\/|\*(?:\s|$))/.test(t) || /^\/\*.*\*\/$/.test(t);
  if (HASH_LIKE.test(path)) return t.startsWith('#') && !t.startsWith('#!');
  return false;
}

/** Contiguous `-L start,end` ranges for the lines to blame. */
export function blameRanges(lines: readonly number[]): [number, number][] {
  const sorted = [...new Set(lines)].sort((a, b) => a - b);
  const ranges: [number, number][] = [];
  for (const l of sorted) {
    const last = ranges.at(-1);
    if (last && l === last[1] + 1) last[1] = l;
    else ranges.push([l, l]);
  }
  return ranges;
}

export interface BlamedLine {
  sha: string;
  /** Line number in the blamed revision. */
  line: number;
  committerTime: number | null;
  boundary: boolean;
}

/** Parses `git blame --porcelain` output. */
export function parseBlamePorcelain(output: string): BlamedLine[] {
  const lines = output.split('\n');
  const info = new Map<string, { time: number | null; boundary: boolean }>();
  const result: BlamedLine[] = [];
  let current: { sha: string; line: number } | null = null;
  for (const l of lines) {
    const header = /^([0-9a-f]{40}) \d+ (\d+)(?: \d+)?$/.exec(l);
    if (header) {
      current = { sha: header[1]!, line: Number(header[2]) };
      if (!info.has(current.sha)) info.set(current.sha, { time: null, boundary: false });
      continue;
    }
    if (!current) continue;
    if (l.startsWith('committer-time ')) info.get(current.sha)!.time = Number(l.slice(15));
    else if (l === 'boundary') info.get(current.sha)!.boundary = true;
    else if (l.startsWith('\t')) {
      result.push({ sha: current.sha, line: current.line, committerTime: null, boundary: false });
      current = null;
    }
  }
  return result.map((r) => ({
    ...r,
    committerTime: info.get(r.sha)!.time,
    boundary: info.get(r.sha)!.boundary,
  }));
}

export interface SzzInput {
  fixSha: string;
  fixCommittedAt: number;
  fix: FixClass;
  /** Blamed lines per file (parent-side path). */
  blamed: ReadonlyMap<string, readonly BlamedLine[]>;
  /** Mainline owner of any commit; unknown commits map to themselves. */
  owners: ReadonlyMap<string, string>;
}

/**
 * Bug-inducing candidates of one fix: the commits that last touched the blamed lines, excluding the fix itself,
 * boundary commits, and — when the bug issue's creation time is known — commits made after the issue was opened
 * (they cannot have caused a bug that was already reported). Candidates are reported at their mainline owner.
 */
export function szzLinks(input: SzzInput): BugLink[] {
  const files = new Map<string, Set<string>>();
  for (const [path, blamed] of input.blamed)
    for (const b of blamed) {
      if (b.boundary || b.sha === input.fixSha) continue;
      if (
        input.fix.issueCreatedAt !== null &&
        b.committerTime !== null &&
        b.committerTime > input.fix.issueCreatedAt
      )
        continue;
      const owner = input.owners.get(b.sha) ?? b.sha;
      if (owner === input.fixSha) continue;
      const set = files.get(owner) ?? new Set<string>();
      set.add(path);
      files.set(owner, set);
    }
  const knownAt = Math.max(input.fixCommittedAt, input.fix.labelKnownAt ?? input.fixCommittedAt);
  return [...files.entries()]
    .map(([inducingSha, fs]) => ({
      fixSha: input.fixSha,
      inducingSha,
      method: 'szz' as const,
      confidence: input.fix.confidence,
      files: [...fs].sort(),
      knownAt,
      issueNumbers: input.fix.issues,
    }))
    .sort(compareLinks);
}
