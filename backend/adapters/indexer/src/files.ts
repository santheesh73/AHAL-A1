// Reading source files and the tree-sitter wasm bytes. All file-system reads for parsing happen here.
// Symlinks are never followed and nothing outside the checkout is read.
import { lstat, readFile, realpath } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join, sep } from 'node:path';

import type { GrammarBytes } from '@ahal/core-parser';

const require = createRequire(import.meta.url);

export const SOURCE_FILE = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;
const IGNORED_DIR =
  /(^|\/)(node_modules|dist|build|coverage|\.next|\.turbo|\.output|\.nuxt|\.svelte-kit|out|vendor)\//;
const GENERATED = /(\.min\.js|\.bundle\.js|\.d\.ts\.map|\.map)$/;

/** Source files worth parsing: TS/JS, not in build output or vendored folders. Declaration files are kept. */
export const isSourcePath = (path: string) =>
  SOURCE_FILE.test(path) && !IGNORED_DIR.test(path) && !GENERATED.test(path);

export interface SourceFile {
  path: string;
  text: string;
}

export interface ReadResult {
  files: SourceFile[];
  /** Over `maxBytes` (→ parse_timeout). */
  tooLarge: string[];
  /** Not read: the analysis byte budget (`totalBytes`) was spent before them (→ parse_timeout). */
  overBudget: string[];
  /** Symlinks, paths escaping the checkout, non-files, unreadable. */
  rejected: string[];
  bytes: number;
}

export type InsideRead =
  { kind: 'text'; text: string } | { kind: 'too-large' } | { kind: 'rejected' };

/**
 * Reads `path` under `root` only if it is a regular file (not a symlink) that really lives inside `root`.
 * Symlinks, non-files and paths that escape the checkout are rejected.
 */
export async function readInside(
  root: string,
  path: string,
  maxBytes: number,
): Promise<InsideRead> {
  try {
    const realRoot = await realpath(root);
    const full = join(root, path);
    const info = await lstat(full);
    if (!info.isFile()) return { kind: 'rejected' };
    const real = await realpath(full);
    if (!real.startsWith(`${realRoot}${sep}`)) return { kind: 'rejected' }; // an intermediate directory symlink escaped the checkout
    if (info.size > maxBytes) return { kind: 'too-large' };
    return { kind: 'text', text: await readFile(real, 'utf8') };
  } catch {
    return { kind: 'rejected' };
  }
}

/**
 * Reads `paths` in the given order. `maxBytes` caps one file; `totalBytes` caps the whole read (B9): once a file
 * would take the total past it, that file and every later one are listed in `overBudget` and not read. The order
 * is the caller's, so which files fall outside the budget is deterministic for the same inputs.
 */
export async function readSourceFiles(
  root: string,
  paths: readonly string[],
  options: { maxBytes?: number; totalBytes?: number } = {},
): Promise<ReadResult> {
  const maxBytes = options.maxBytes ?? 2_000_000;
  const totalBytes = options.totalBytes ?? Number.POSITIVE_INFINITY;
  const out: ReadResult = { files: [], tooLarge: [], overBudget: [], rejected: [], bytes: 0 };
  for (const [i, path] of paths.entries()) {
    const read = await readInside(root, path, maxBytes);
    if (read.kind === 'text' && out.bytes + Buffer.byteLength(read.text) > totalBytes) {
      out.overBudget.push(...paths.slice(i));
      break;
    }
    if (read.kind === 'rejected') out.rejected.push(path);
    else if (read.kind === 'too-large') out.tooLarge.push(path);
    else {
      out.files.push({ path, text: read.text });
      out.bytes += Buffer.byteLength(read.text);
    }
  }
  return out;
}

/** web-tree-sitter runtime + TS/TSX grammars, read from the installed packages. */
export async function loadGrammarBytes(): Promise<GrammarBytes> {
  const read = async (spec: string) => new Uint8Array(await readFile(require.resolve(spec)));
  const [runtime, typescript, tsx] = await Promise.all([
    read('web-tree-sitter/web-tree-sitter.wasm'),
    read('tree-sitter-typescript/tree-sitter-typescript.wasm'),
    read('tree-sitter-typescript/tree-sitter-tsx.wasm'),
  ]);
  return { runtime, typescript, tsx };
}
