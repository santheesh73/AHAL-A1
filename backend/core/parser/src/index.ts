// @ahal/core-parser — pure, deterministic. Tree-sitter syntax + SCIP semantic resolution (ADR 0002).
// B1 spikes the resolver; B2 implements this package. No I/O: callers pass file contents in.
import type { ItemKind, Resolution, UnresolvedReason } from '@ahal/contracts';

export const MILESTONE = 'B2';

export interface SourceFile {
  path: string;
  contents: string;
}

export interface ParsedSymbol {
  /** e.g. "src/billing/invoice.ts#calculateTotal" */
  symbolId: string;
  name: string;
  kind: ItemKind;
  file: string;
  lineStart: number;
  lineEnd: number;
  isExported: boolean;
  isTest: boolean;
}

export interface ParsedReference {
  from: string;
  /** null when the target could not be resolved. */
  to: string | null;
  resolution: Resolution;
  /** Set exactly when resolution is UNRESOLVED — nothing is guessed. */
  reason: UnresolvedReason | null;
}

export interface ParseResult {
  symbols: ParsedSymbol[];
  references: ParsedReference[];
}

/** Parses files into symbols and references (B2). */
export function parseFiles(_files: readonly SourceFile[]): ParseResult {
  throw new Error(`parseFiles: not implemented yet (planned for milestone ${MILESTONE})`);
}
