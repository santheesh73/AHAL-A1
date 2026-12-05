// Diff → changed symbols. A symbol changes when a changed line falls inside it and in no smaller symbol
// (innermost wins, so editing a method does not "change" its class). Deleted symbols are found in the base graph.
import type { GraphSnapshot, GraphSymbol } from '@ahal/core-graph';
import { compareStrings } from '@ahal/core-graph';

import type { DiffFile } from './diff.js';

export type ChangeKind = 'added' | 'modified' | 'deleted';

export interface SymbolChange {
  /** Head ID for added/modified symbols, base ID for deleted ones. */
  symbolId: string;
  change: ChangeKind;
}

export interface FoundChanges {
  /** Sorted by symbol ID. */
  changes: SymbolChange[];
  /** Head file nodes of files with any change: traversal seeds for whole-module dependents. */
  touchedFiles: string[];
  /** Files in the diff that carry no line information (binary). */
  binaryFiles: number;
}

const size = (s: GraphSymbol) => s.lineEnd - s.lineStart;

/** Symbols grouped by file, each group ordered for stable output. */
function byFile(symbols: readonly GraphSymbol[]): Map<string, GraphSymbol[]> {
  const out = new Map<string, GraphSymbol[]>();
  for (const s of symbols) {
    const list = out.get(s.file) ?? [];
    list.push(s);
    out.set(s.file, list);
  }
  return out;
}

/** Innermost symbols containing every line in `lines` (ties keep all, in ID order). */
function innermost(symbols: readonly GraphSymbol[], lines: readonly number[]): GraphSymbol[] {
  const containing = symbols.filter((s) => lines.every((l) => s.lineStart <= l && l <= s.lineEnd));
  if (containing.length === 0) return [];
  const min = Math.min(...containing.map(size));
  return containing.filter((s) => size(s) === min);
}

/**
 * One representative line per stretch of `[start, end]` in which the set of containing symbols cannot change
 * (stretches break where a symbol starts or ends). A hunk of tens of thousands of lines then costs one lookup per
 * symbol boundary instead of one per line.
 */
function representativeLines(
  start: number,
  end: number,
  symbols: readonly GraphSymbol[],
): number[] {
  const points = new Set([start]);
  for (const s of symbols) {
    if (s.lineStart > start && s.lineStart <= end) points.add(s.lineStart);
    if (s.lineEnd + 1 > start && s.lineEnd + 1 <= end) points.add(s.lineEnd + 1);
  }
  return [...points].sort((a, b) => a - b);
}

/** Maps a base symbol ID to its head ID when its file was renamed. */
export function mapRenamed(id: string, oldPath: string, path: string): string {
  if (oldPath === path) return id;
  if (id === oldPath) return path;
  return id.startsWith(`${oldPath}#`) ? `${path}${id.slice(oldPath.length)}` : id;
}

export function findChanges(
  base: GraphSnapshot,
  head: GraphSnapshot,
  files: readonly DiffFile[],
): FoundChanges {
  const baseByFile = byFile(base.symbols);
  const headByFile = byFile(head.symbols);
  const baseIds = new Set(base.symbols.map((s) => s.id));
  const headIds = new Set(head.symbols.map((s) => s.id));
  const found = new Map<string, ChangeKind>();
  const touched = new Set<string>();
  let binaryFiles = 0;

  const mark = (id: string, change: ChangeKind) => {
    // A symbol that is both deleted and modified in one diff is reported as deleted (the stronger change).
    if (found.get(id) !== 'deleted') found.set(id, change);
  };

  for (const file of files) {
    if (file.binary) {
      binaryFiles += 1;
      continue;
    }
    const oldSymbols = baseByFile.get(file.oldPath) ?? [];
    const newSymbols = headByFile.get(file.path) ?? [];

    if (file.status === 'deleted') {
      for (const s of oldSymbols) mark(s.id, 'deleted');
      continue;
    }
    if (file.status === 'added' || file.status === 'copied') {
      for (const s of newSymbols) mark(s.id, 'added');
      if (newSymbols.length > 0) touched.add(file.path);
      continue;
    }

    // Head side: added or modified lines, and the position of pure deletions.
    for (const [start, end] of file.added)
      for (const line of representativeLines(start, end, newSymbols))
        for (const s of innermost(newSymbols, [line]))
          mark(s.id, baseIds.has(mapBack(s.id, file)) ? 'modified' : 'added');
    const fileNode = newSymbols.filter((s) => s.kind === 'file');
    for (const after of file.boundaries) {
      // A deletion belongs to a symbol only when text remains on both sides of it inside that symbol; at the
      // very start or end of the file, or in a gap between symbols, it is module-level.
      const hit = after < 1 ? [] : innermost(newSymbols, [after, after + 1]);
      for (const s of hit.length > 0 ? hit : fileNode)
        mark(s.id, baseIds.has(mapBack(s.id, file)) ? 'modified' : 'added');
    }
    // Base side: removed or modified lines; a symbol with no head counterpart was deleted.
    for (const [start, end] of file.removed)
      for (const line of representativeLines(start, end, oldSymbols))
        for (const s of innermost(oldSymbols, [line])) {
          const headId = mapRenamed(s.id, file.oldPath, file.path);
          if (headIds.has(headId)) mark(headId, 'modified');
          else mark(s.id, 'deleted');
        }
    if (
      newSymbols.length > 0 &&
      (file.added.length > 0 || file.removed.length > 0 || file.boundaries.length > 0)
    )
      touched.add(file.path);
  }

  const changes = [...found.entries()]
    .map(([symbolId, change]) => ({ symbolId, change }))
    .sort((a, b) => compareStrings(a.symbolId, b.symbolId));
  return { changes, touchedFiles: [...touched].sort(compareStrings), binaryFiles };
}

/** Base ID of a head symbol in a (possibly renamed) file. */
function mapBack(id: string, file: DiffFile): string {
  return mapRenamed(id, file.path, file.oldPath);
}
