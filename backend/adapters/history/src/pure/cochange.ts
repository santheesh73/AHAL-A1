// Co-change coupling (pure): which files change together in the history before the cutoff.
//   support(A,B)      = counted commits touching both A and B
//   confidence(A→B)   = support(A,B) / commits(A)
// Directional: a file that changes with everything has low confidence towards each partner, but each partner can
// have high confidence towards it.

export interface CochangeConfig {
  /** Window ending at the cutoff, in days (24 months by default). */
  windowDays: number;
  minSupport: number;
  minConfidence: number;
}

export const DEFAULT_COCHANGE_CONFIG: CochangeConfig = {
  windowDays: 730,
  minSupport: 3,
  minConfidence: 0.3,
};

export interface CochangeCommit {
  sha: string;
  /** Position on the mined line; orders commits when present (immune to clock skew). */
  seq?: number;
  committedAt: number;
  /** Counted files at this commit (paths at the time of the commit). */
  counted: readonly string[];
  /** Renames in this commit: [old path, new path]. */
  renames: readonly (readonly [string, string])[];
}

export interface CochangePair {
  from: string;
  to: string;
  support: number;
  /** Commits touching `from` in the window. */
  commitsFrom: number;
  confidence: number;
}

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Commits inside the window that ends (exclusively) at `cutoffTime`. Callers apply the `asOf` filter first. */
export function inWindow<T extends { committedAt: number }>(
  commits: readonly T[],
  cutoffTime: number,
  windowDays: number,
): T[] {
  const start = cutoffTime - windowDays * 86_400;
  return commits.filter((c) => c.committedAt >= start && c.committedAt < cutoffTime);
}

/**
 * Pairs over `commits` (already cut off and windowed). Paths are reported under their latest name in the window:
 * renames are followed backwards, so a file's history survives a move.
 */
export function cochangePairs(
  commits: readonly CochangeCommit[],
  config: CochangeConfig = DEFAULT_COCHANGE_CONFIG,
): CochangePair[] {
  const newestFirst = [...commits].sort(
    (a, b) =>
      (a.seq !== undefined && b.seq !== undefined
        ? b.seq - a.seq
        : b.committedAt - a.committedAt) || cmp(a.sha, b.sha),
  );
  const alias = new Map<string, string>();
  const canonical = (p: string) => alias.get(p) ?? p;
  const fileCommits = new Map<string, number>();
  const support = new Map<string, Map<string, number>>();
  for (const c of newestFirst) {
    // Renames recorded in this commit apply to the commits before it.
    const files = [...new Set(c.counted.map(canonical))].sort(cmp);
    for (const [oldPath, newPath] of c.renames) alias.set(oldPath, canonical(newPath));
    for (const a of files) {
      fileCommits.set(a, (fileCommits.get(a) ?? 0) + 1);
      let row = support.get(a);
      if (!row) support.set(a, (row = new Map<string, number>()));
      for (const b of files) if (a !== b) row.set(b, (row.get(b) ?? 0) + 1);
    }
  }
  const pairs: CochangePair[] = [];
  for (const [from, row] of support) {
    const commitsFrom = fileCommits.get(from)!;
    for (const [to, s] of row) {
      const confidence = s / commitsFrom;
      if (s >= config.minSupport && confidence >= config.minConfidence)
        pairs.push({ from, to, support: s, commitsFrom, confidence });
    }
  }
  return pairs.sort((a, b) => cmp(a.from, b.from) || cmp(a.to, b.to));
}

export interface MissingPartner {
  /** A file in the change. */
  file: string;
  /** Its usual partner, absent from the change. */
  partner: string;
  support: number;
  confidence: number;
}

/** Usual partners of the changed files that the change does not touch (the `history` risk term, B4). */
export function missingPartners(
  pairs: readonly CochangePair[],
  changed: readonly string[],
): MissingPartner[] {
  const inChange = new Set(changed);
  return pairs
    .filter((p) => inChange.has(p.from) && !inChange.has(p.to))
    .map((p) => ({ file: p.from, partner: p.to, support: p.support, confidence: p.confidence }))
    .sort(
      (a, b) => b.confidence - a.confidence || cmp(a.file, b.file) || cmp(a.partner, b.partner),
    );
}
