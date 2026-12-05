// Small deterministic helpers shared by the harness (no clocks, no randomness).

/** Code files the benchmark evaluates (TS / JS sources, tests included; declaration files excluded). */
export const isCodeFile = (path: string): boolean =>
  /\.(?:[cm]?[jt]sx?)$/.test(path) && !/\.d\.[cm]?ts$/.test(path);

/** Byte-order string comparison (locale-independent). */
export const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** FNV-1a 32-bit: the deterministic sampling order. */
export function fnv32(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/** Distinct values in first-seen order. */
export function distinct<T>(values: Iterable<T>): T[] {
  const seen = new Set<T>();
  const out: T[] = [];
  for (const v of values)
    if (!seen.has(v)) {
      seen.add(v);
      out.push(v);
    }
  return out;
}

export const round4 = (x: number): number => Math.round(x * 10_000) / 10_000;

export const DAY = 86_400;
