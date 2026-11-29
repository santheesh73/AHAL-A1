// Tier 2 (semantics): a lookup over a SCIP index (scip-typescript output), decoded from bytes the adapter
// passes in. Positions are UTF-16 code units, the same unit tree-sitter uses for JS strings.
import { fromBinary } from '@bufbuild/protobuf';
import { IndexSchema, SymbolRole } from '@scip-code/scip';

import type { Pos } from './sites.js';

export interface ScipDefinition {
  path: string;
  at: Pos;
}

export interface ScipLookup {
  readonly documentCount: number;
  hasDocument(path: string): boolean;
  /** Symbol of the occurrence that starts at `at` in `path` (definitions included), or null. */
  symbolAt(path: string, at: Pos): string | null;
  /** In-repo definition of a symbol, or null when it is defined outside the index (external). */
  definitionOf(symbol: string, fromPath: string): ScipDefinition | null;
}

export const isLocalSymbol = (symbol: string) => symbol.startsWith('local ');

const key = (line: number, col: number) => line * 1_000_003 + col;

/** Decodes a SCIP index. Only occurrence starts and definitions are kept, to bound memory on large repos. */
export function decodeScipIndex(bytes: Uint8Array): ScipLookup {
  const index = fromBinary(IndexSchema, bytes);
  const occurrences = new Map<string, Map<number, string>>();
  const globals = new Map<string, ScipDefinition>();
  const locals = new Map<string, ScipDefinition>();
  for (const doc of index.documents) {
    const byPos = new Map<number, string>();
    for (const occ of doc.occurrences) {
      const [line, col] = occ.range;
      if (line === undefined || col === undefined || !occ.symbol) continue;
      const k = key(line, col);
      // Keep the first occurrence at a position (SCIP sorts by range); definitions win over references.
      const isDefinition = (occ.symbolRoles & SymbolRole.Definition) !== 0;
      if (!byPos.has(k) || isDefinition) byPos.set(k, occ.symbol);
      if (isDefinition) {
        const def = { path: doc.relativePath, at: { line, col } };
        if (isLocalSymbol(occ.symbol)) locals.set(`${doc.relativePath}\0${occ.symbol}`, def);
        else if (!globals.has(occ.symbol)) globals.set(occ.symbol, def);
      }
    }
    occurrences.set(doc.relativePath, byPos);
  }
  return {
    documentCount: index.documents.length,
    hasDocument: (path) => occurrences.has(path),
    symbolAt: (path, at) => occurrences.get(path)?.get(key(at.line, at.col)) ?? null,
    definitionOf: (symbol, fromPath) =>
      (isLocalSymbol(symbol) ? locals.get(`${fromPath}\0${symbol}`) : globals.get(symbol)) ?? null,
  };
}

/** `scip-typescript npm <package> <version> <descriptors>` → its parts (null for local or malformed symbols). */
function scipParts(symbol: string): { pkg: string; descriptors: string } | null {
  if (isLocalSymbol(symbol)) return null;
  const parts = symbol.split(' ');
  if (parts.length < 5) return null;
  return { pkg: parts[2]!, descriptors: parts.slice(4).join(' ') };
}

/** Package name of a global SCIP symbol (`@trpc/server`), or null. */
export const scipPackage = (symbol: string): string | null => scipParts(symbol)?.pkg ?? null;

const FILE_DESCRIPTOR = /^((?:[^`/]+\/|`[^`]+`\/)*?)`([^`]+\.(?:[mc]?[jt]sx?|d\.ts))`\//;

/** Package-relative source file a SCIP symbol is defined in (`src/core/router.ts`), or null. */
export function scipDescriptorPath(symbol: string): string | null {
  const p = scipParts(symbol);
  if (!p) return null;
  const m = FILE_DESCRIPTOR.exec(p.descriptors);
  return m ? `${m[1]!.replace(/`/g, '')}${m[2]!}` : null;
}

/**
 * Readable name from a SCIP global symbol's descriptors, used when no tree-sitter declaration sits at the
 * definition (e.g. object-literal members): `src/\`a.ts\`/Foo#bar().` → `Foo.bar`.
 */
export function scipDescriptorName(symbol: string): string {
  const p = scipParts(symbol);
  const descriptors = p ? p.descriptors : symbol;
  const m = FILE_DESCRIPTOR.exec(descriptors);
  const afterFile = m ? descriptors.slice(m[0].length) : descriptors;
  return afterFile
    .replace(/\(\+?\d*\)\.?/g, '')
    .replace(/\[[^\]]*\]/g, '')
    .split(/[#./:]/)
    .map((x) => x.replace(/`/g, ''))
    .filter(Boolean)
    .join('.');
}
