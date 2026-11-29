// B1 measurement of the PR-time hybrid strategy (ADR 0002): a full two-tier snapshot for the base commit;
// at PR time, only changed files are re-parsed and their outgoing calls resolved through the base
// (carry-over of unchanged call sites, then syntactic binding), then callers are found by reverse traversal
// on the base graph. Pure.
import { classifySyntactic, type ClassifiedSite, type ClassifyContext } from '../src/classify.js';
import { compareStrings } from '../src/order.js';
import type { CallSite, Declaration, FileSites, Span } from '../src/sites.js';

// ── Minimal unified-diff reader (`git diff -U0 -M`). B2 replaces this with the real diff parser. ──────────

export interface DiffFile {
  path: string;
  oldPath: string | null;
  status: 'added' | 'modified' | 'deleted' | 'renamed';
  /** 0-based inclusive line ranges in the new file. */
  added: [number, number][];
  /** 0-based inclusive line ranges in the old file. */
  removed: [number, number][];
}

export function parseDiffHunks(text: string): DiffFile[] {
  const files: DiffFile[] = [];
  let cur: DiffFile | null = null;
  for (const line of text.split('\n')) {
    const header = /^diff --git a\/(.+) b\/(.+)$/.exec(line);
    if (header) {
      cur = { path: header[2]!, oldPath: header[1]!, status: 'modified', added: [], removed: [] };
      files.push(cur);
      continue;
    }
    if (!cur) continue;
    if (line.startsWith('new file mode')) cur.status = 'added';
    else if (line.startsWith('deleted file mode')) cur.status = 'deleted';
    else if (line.startsWith('rename from ')) {
      cur.status = 'renamed';
      cur.oldPath = line.slice('rename from '.length);
    } else if (line.startsWith('rename to ')) cur.path = line.slice('rename to '.length);
    else {
      const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
      if (hunk) {
        const [oldStart, oldLen, newStart, newLen] = [
          Number(hunk[1]),
          Number(hunk[2] ?? 1),
          Number(hunk[3]),
          Number(hunk[4] ?? 1),
        ];
        if (oldLen > 0) cur.removed.push([oldStart - 1, oldStart - 1 + oldLen - 1]);
        if (newLen > 0) cur.added.push([newStart - 1, newStart - 1 + newLen - 1]);
      }
    }
  }
  for (const f of files) if (f.status === 'modified' && f.oldPath === f.path) f.oldPath = f.path;
  return files;
}

export const linesChanged = (files: readonly DiffFile[]) =>
  files.reduce(
    (n, f) => n + [...f.added, ...f.removed].reduce((m, [a, b]) => m + (b - a + 1), 0),
    0,
  );

// ── Base snapshot ─────────────────────────────────────────────────────────────────────────────────────────

export interface BaseSnapshot {
  files: ReadonlyMap<string, FileSites>;
  /** Carry-over table: `<enclosing>|<callee>|<ordinal>` → base classification. */
  carry: ReadonlyMap<string, ClassifiedSite>;
  /** Reverse call adjacency: target symbol → sorted callers. */
  reverse: ReadonlyMap<string, readonly string[]>;
  edges: number;
}

/** Keys call sites by enclosing symbol, callee text and ordinal — line-independent, so unchanged calls match. */
export function siteKeys(sites: readonly CallSite[]): string[] {
  const seen = new Map<string, number>();
  return sites.map((s) => {
    const k = `${s.enclosing}|${s.callee}`;
    const n = (seen.get(k) ?? 0) + 1;
    seen.set(k, n);
    return `${k}|${n}`;
  });
}

export function buildBaseSnapshot(
  files: readonly FileSites[],
  classified: ReadonlyMap<string, readonly ClassifiedSite[]>,
): BaseSnapshot {
  const carry = new Map<string, ClassifiedSite>();
  const reverse = new Map<string, Set<string>>();
  let edges = 0;
  for (const file of files) {
    const sites = classified.get(file.path) ?? [];
    const keys = siteKeys(sites.map((c) => c.site));
    sites.forEach((c, i) => {
      carry.set(keys[i]!, c);
      if (c.target && c.target !== c.site.enclosing) {
        const callers = reverse.get(c.target) ?? new Set<string>();
        if (!callers.has(c.site.enclosing)) edges += 1;
        callers.add(c.site.enclosing);
        reverse.set(c.target, callers);
      }
    });
  }
  const sortedReverse = new Map(
    [...reverse].map(([k, v]) => [k, [...v].sort(compareStrings)] as const),
  );
  return { files: new Map(files.map((f) => [f.path, f])), carry, reverse: sortedReverse, edges };
}

/** Hybrid classification of a changed file: carry unchanged sites from the base, bind the rest syntactically. */
export function hybridClassifyFile(
  base: BaseSnapshot,
  ctx: ClassifyContext,
  head: FileSites,
): ClassifiedSite[] {
  const keys = siteKeys(head.callSites);
  return head.callSites.map((site, i) => {
    const carried = base.carry.get(keys[i]!);
    if (carried && carried.resolution !== 'UNRESOLVED') return { ...carried, site, via: 'carry' };
    return classifySyntactic(ctx, head, site);
  });
}

// ── Changed symbols and reverse traversal ─────────────────────────────────────────────────────────────────

const overlaps = (s: Span, [a, b]: [number, number]) => s.start.line <= b && s.end.line >= a;

/** Changed symbols of one file: declarations touched by the diff (innermost wins), deleted declarations, or the file. */
export function changedSymbols(
  diff: DiffFile,
  before: FileSites | undefined,
  after: FileSites | undefined,
): string[] {
  const out = new Set<string>();
  const cmp = (x: { line: number; col: number }, y: { line: number; col: number }) =>
    x.line - y.line || x.col - y.col;
  const strictlyInside = (o: Declaration, d: Declaration) =>
    o !== d &&
    cmp(o.span.start, d.span.start) >= 0 &&
    cmp(o.span.end, d.span.end) <= 0 &&
    (cmp(o.span.start, d.span.start) > 0 || cmp(o.span.end, d.span.end) < 0);
  // Innermost declarations win: a changed method is reported, not its whole class.
  const touched = (decls: readonly Declaration[], ranges: readonly [number, number][]) => {
    const hit = decls.filter((d) => ranges.some((r) => overlaps(d.span, r)));
    return hit.filter((d) => !hit.some((o) => strictlyInside(o, d)));
  };
  if (diff.status === 'added') for (const d of after?.declarations ?? []) out.add(d.id);
  else if (diff.status === 'deleted') for (const d of before?.declarations ?? []) out.add(d.id);
  else {
    for (const d of touched(after?.declarations ?? [], diff.added)) out.add(d.id);
    // Declarations touched in the old file: modified ones keep their ID; deleted ones are changed too.
    for (const d of touched(before?.declarations ?? [], diff.removed)) out.add(d.id);
  }
  if (out.size === 0) out.add(diff.status === 'deleted' ? (diff.oldPath ?? diff.path) : diff.path);
  return [...out].sort();
}

export interface Reached {
  id: string;
  depth: number;
}

/** Breadth-first reverse traversal from `starts`, depth-capped, with stable (sorted) ordering. */
export function reverseBfs(
  reverse: ReadonlyMap<string, readonly string[]>,
  starts: readonly string[],
  maxDepth = 6,
): Reached[] {
  const depth = new Map<string, number>();
  let frontier = [...new Set(starts)].sort();
  for (const s of frontier) depth.set(s, 0);
  for (let d = 1; d <= maxDepth && frontier.length > 0; d++) {
    const next: string[] = [];
    for (const node of frontier) {
      for (const caller of reverse.get(node) ?? []) {
        if (depth.has(caller)) continue;
        depth.set(caller, d);
        next.push(caller);
      }
    }
    frontier = next.sort();
  }
  return [...depth]
    .map(([id, d]) => ({ id, depth: d }))
    .sort((a, b) => a.depth - b.depth || compareStrings(a.id, b.id));
}

// ── Accuracy and ID stability ─────────────────────────────────────────────────────────────────────────────

export interface Agreement {
  sites: number;
  /** Sites the full two-tier index resolves to an in-repo target. */
  truthResolved: number;
  /** …of which the hybrid finds the same target. */
  sameTarget: number;
  /** Sites where the hybrid's resolution class (SEMANTIC/SYNTACTIC/EXTERNAL/UNRESOLVED ignoring tier) agrees. */
  sameResolution: number;
  /** Truth resolved in-repo, hybrid UNRESOLVED. */
  missed: number;
  /** The same three counts restricted to sites the hybrid bound afresh (not carried from the base). */
  freshSites: number;
  freshTruthResolved: number;
  freshSameTarget: number;
}

const resolvedClass = (r: string) => (r === 'SEMANTIC' || r === 'SYNTACTIC' ? 'RESOLVED' : r);

export function compareToTruth(
  hybrid: readonly ClassifiedSite[],
  truth: readonly ClassifiedSite[],
): Agreement {
  const key = (c: ClassifiedSite) =>
    `${c.site.span.start.line}:${c.site.span.start.col}:${c.site.callee}`;
  const byKey = new Map(hybrid.map((c) => [key(c), c]));
  const out: Agreement = {
    sites: 0,
    truthResolved: 0,
    sameTarget: 0,
    sameResolution: 0,
    missed: 0,
    freshSites: 0,
    freshTruthResolved: 0,
    freshSameTarget: 0,
  };
  for (const t of truth) {
    const h = byKey.get(key(t));
    if (!h) continue;
    const fresh = h.via !== 'carry';
    out.sites += 1;
    if (fresh) out.freshSites += 1;
    if (resolvedClass(h.resolution) === resolvedClass(t.resolution)) out.sameResolution += 1;
    if (t.target && (t.resolution === 'SEMANTIC' || t.resolution === 'SYNTACTIC')) {
      out.truthResolved += 1;
      if (fresh) out.freshTruthResolved += 1;
      if (h.target === t.target) {
        out.sameTarget += 1;
        if (fresh) out.freshSameTarget += 1;
      }
      if (h.resolution === 'UNRESOLVED') out.missed += 1;
    }
  }
  return out;
}

export interface Survival {
  before: number;
  survived: number;
}

/** How many IDs of `before` still exist in `after`. */
export function idSurvival(before: Iterable<string>, after: Iterable<string>): Survival {
  const b = new Set(before);
  const a = new Set(after);
  let survived = 0;
  for (const id of b) if (a.has(id)) survived += 1;
  return { before: b.size, survived };
}

/**
 * ID stability for the declarations a PR actually touched: of the old declarations overlapping a removed
 * range whose qualified name still exists afterwards (edited in place, not deleted or renamed), how many keep
 * their exact ID. Full IDs, so a file move counts as a change.
 */
export function touchedSurvival(diff: DiffFile, before: FileSites, after: FileSites): Survival {
  const afterIds = new Set(after.declarations.map((d) => d.id));
  const afterNames = new Set(after.declarations.map((d) => d.qualifiedName));
  const touched = before.declarations.filter(
    (d) => diff.removed.some((r) => overlaps(d.span, r)) && afterNames.has(d.qualifiedName),
  );
  return { before: touched.length, survived: touched.filter((d) => afterIds.has(d.id)).length };
}

/** Line-based IDs (`path:line:name`) — the alternative the ADR rejects; measured for comparison. */
export const lineIds = (file: FileSites) =>
  file.declarations.map((d) => `${file.path}:${d.nameAt.line}:${d.qualifiedName}`);
