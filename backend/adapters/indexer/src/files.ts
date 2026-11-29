// Reading source files and the tree-sitter wasm bytes. All file-system reads for parsing happen here.
import { readFile, stat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';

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
  /** Paths over `maxBytes` (counted as parse_timeout) or unreadable. */
  skipped: string[];
  bytes: number;
}

export async function readSourceFiles(
  root: string,
  paths: readonly string[],
  options: { maxBytes?: number } = {},
): Promise<ReadResult> {
  const maxBytes = options.maxBytes ?? 1_000_000;
  const files: SourceFile[] = [];
  const skipped: string[] = [];
  let bytes = 0;
  for (const path of paths) {
    try {
      const full = join(root, path);
      const info = await stat(full);
      if (!info.isFile() || info.size > maxBytes) {
        skipped.push(path);
        continue;
      }
      const text = await readFile(full, 'utf8');
      bytes += info.size;
      files.push({ path, text });
    } catch {
      skipped.push(path);
    }
  }
  return { files, skipped, bytes };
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
