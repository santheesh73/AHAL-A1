// The five ranked methods (ADR 0015). Every method returns distinct code files, best first; all are evaluated at
// the same k. The four baselines start with the PR's changed files — every method knows the diff — and differ in
// what they add after them. `ahal` is the product's own ranking (B4 graph nodes in rank order), unmodified.
import type { BaselineMethod } from '@ahal/contracts';
import type { CochangePair } from '@ahal/history';

import { cmp, distinct, isCodeFile } from '../harness/util.js';

export type Method = BaselineMethod;

/** Contract order (E14 rows). */
export const METHODS: readonly Method[] = [
  'ahal',
  'changed_files',
  'directory',
  'cochange',
  'static',
];

/** Rankings are kept to this length (the largest k evaluated). */
export const MAX_K = 100;

export interface ChangedFile {
  /** Path at the head (the old path for a deletion). */
  path: string;
  /** Added + removed lines. */
  lines: number;
}

export interface PrSignals {
  changed: readonly ChangedFile[];
  /** Files at the base commit. */
  baseFiles: readonly string[];
  /** B2 impact: affected (non-changed) items. */
  affected: readonly { symbolId: string; file: string; depth: number }[];
  /** B4 report graph nodes' files, in rank order. */
  ahal: readonly string[];
  /** Co-change pairs from the changed files, as of the base. */
  cochange: readonly CochangePair[];
}

export type Rankings = Record<Method, string[]>;

const finish = (files: Iterable<string>) => distinct([...files].filter(isCodeFile)).slice(0, MAX_K);

/** The changed files, most-changed first (ties by path). */
export const changedFirst = (changed: readonly ChangedFile[]): string[] =>
  [...changed].sort((a, b) => b.lines - a.lines || cmp(a.path, b.path)).map((c) => c.path);

const segments = (file: string) => file.split('/').slice(0, -1);

/** Directory tree distance: steps up from `a`'s directory to the common ancestor, then down to `b`'s. */
export function dirDistance(a: string, b: string): number {
  const x = segments(a);
  const y = segments(b);
  let common = 0;
  while (common < x.length && common < y.length && x[common] === y[common]) common++;
  return x.length - common + (y.length - common);
}

export function directoryRanking(
  changed: readonly ChangedFile[],
  baseFiles: readonly string[],
): string[] {
  const first = changedFirst(changed);
  const changedSet = new Set(first);
  const others = baseFiles
    .filter((f) => isCodeFile(f) && !changedSet.has(f))
    .map((f) => ({ f, d: Math.min(...first.map((c) => dirDistance(c, f))) }))
    .sort((a, b) => a.d - b.d || cmp(a.f, b.f));
  return finish([...first, ...others.map((o) => o.f)]);
}

export function cochangeRanking(
  changed: readonly ChangedFile[],
  pairs: readonly CochangePair[],
): string[] {
  const first = changedFirst(changed);
  const changedSet = new Set(first);
  const best = new Map<string, { confidence: number; support: number }>();
  for (const p of pairs) {
    if (!changedSet.has(p.from) || changedSet.has(p.to)) continue;
    const cur = best.get(p.to);
    if (
      !cur ||
      p.confidence > cur.confidence ||
      (p.confidence === cur.confidence && p.support > cur.support)
    )
      best.set(p.to, { confidence: p.confidence, support: p.support });
  }
  const partners = [...best]
    .sort(([fa, a], [fb, b]) => b.confidence - a.confidence || b.support - a.support || cmp(fa, fb))
    .map(([f]) => f);
  return finish([...first, ...partners]);
}

export function staticRanking(
  changed: readonly ChangedFile[],
  affected: PrSignals['affected'],
): string[] {
  const items = [...affected].sort((a, b) => a.depth - b.depth || cmp(a.symbolId, b.symbolId));
  return finish([...changedFirst(changed), ...items.map((i) => i.file)]);
}

export function rankAll(s: PrSignals): Rankings {
  return {
    ahal: finish(s.ahal),
    changed_files: finish(changedFirst(s.changed)),
    directory: directoryRanking(s.changed, s.baseFiles),
    cochange: cochangeRanking(s.changed, s.cochange),
    static: staticRanking(s.changed, s.affected),
  };
}
