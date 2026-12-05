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

export async function readSourceFiles(
  root: string,
  paths: readonly string[],
  options: { maxBytes?: number } = {},
): Promise<ReadResult> {
  const maxBytes = options.maxBytes ?? 2_000_000;
  const out: ReadResult = { files: [], tooLarge: [], rejected: [], bytes: 0 };
  for (const path of paths) {
    const read = await readInside(root, path, maxBytes);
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
