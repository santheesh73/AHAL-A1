// Tree-sitter runtime. Pure: every byte (runtime + grammars) is passed in by the caller (an adapter);
// nothing is read from disk or fetched here. Wall-clock timeouts are the adapter's job; core only applies
// a deterministic size budget (files above it are reported as `parse_timeout`).
import { Language, Parser, type Tree } from 'web-tree-sitter';

export interface GrammarBytes {
  /** web-tree-sitter's own `web-tree-sitter.wasm`. */
  runtime: Uint8Array;
  /** tree-sitter-typescript `tree-sitter-typescript.wasm`. */
  typescript: Uint8Array;
  /** tree-sitter-typescript `tree-sitter-tsx.wasm`. */
  tsx: Uint8Array;
}

export type SourceLanguage = 'typescript' | 'tsx';

/** Files larger than this (UTF-16 code units ≈ characters) are not parsed: deterministic `parse_timeout`. */
export const DEFAULT_MAX_PARSE_CHARS = 1_000_000;

export interface TsParser {
  /** Parses `text` with the grammar for `path`. Returns null when the file exceeds the size budget. */
  parse(path: string, text: string): Tree | null;
}

/** `.ts`/`.mts`/`.cts`/`.d.ts` use the TypeScript grammar; everything else (`.tsx`, `.js`, `.jsx`, …) uses TSX. */
export function languageFor(path: string): SourceLanguage {
  return /\.[mc]?ts$/.test(path) ? 'typescript' : 'tsx';
}

let runtimeReady: Promise<void> | undefined;

export async function createParser(
  bytes: GrammarBytes,
  options: { maxChars?: number } = {},
): Promise<TsParser> {
  runtimeReady ??= Parser.init({ wasmBinary: bytes.runtime });
  await runtimeReady;
  const [typescript, tsx] = await Promise.all([
    Language.load(bytes.typescript),
    Language.load(bytes.tsx),
  ]);
  const parsers: Record<SourceLanguage, Parser> = { typescript: new Parser(), tsx: new Parser() };
  parsers.typescript.setLanguage(typescript);
  parsers.tsx.setLanguage(tsx);
  const maxChars = options.maxChars ?? DEFAULT_MAX_PARSE_CHARS;
  return {
    parse(path, text) {
      if (text.length > maxChars) return null;
      return parsers[languageFor(path)].parse(text);
    },
  };
}
