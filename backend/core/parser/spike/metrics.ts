// B1 measurement: aggregate classification results into the per-repo resolution metrics. Pure.
import type { UnresolvedReason } from '@ahal/contracts';

import type { ClassifiedSite, SiteResolution } from '../src/classify.js';
import { compareStrings } from '../src/order.js';
import type { FileSites } from '../src/sites.js';

export const UNRESOLVED_REASONS: readonly UnresolvedReason[] = [
  'dynamic_import',
  'eval',
  'computed_call',
  'untyped_any',
  'parse_timeout',
  'unsupported_syntax',
];

export interface ResolutionCounts {
  total: number;
  SEMANTIC: number;
  SYNTACTIC: number;
  UNRESOLVED: number;
  EXTERNAL: number;
  byReason: Record<UnresolvedReason, number>;
}

export interface ResolutionMetrics {
  files: number;
  filesTooLarge: number;
  filesWithSyntaxErrors: number;
  symbols: number;
  callSites: number;
  byKind: Record<'call' | 'new' | 'jsx', number>;
  routes: number;
  dynamicImports: { literal: number; computed: number };
  counts: ResolutionCounts;
  /** UNRESOLVED / (SEMANTIC + SYNTACTIC + UNRESOLVED): call sites whose target should be in the repo. */
  unresolvedRate: number;
  semanticRate: number;
  syntacticRate: number;
  /** Share of all sites whose target is outside the repo. */
  externalShare: number;
  byShape: Record<string, ResolutionCounts>;
  /** The same counts split by file class: test files (`*.test.*`, `*.spec.*`, `__tests__/`) vs everything else. */
  byFileClass: { source: ResolutionCounts; test: ResolutionCounts };
}

/** Test-file rule shared with B2's node classification: `*.test.*`, `*.spec.*` or a `__tests__/` folder. */
export const isTestPath = (path: string) =>
  /(^|\/)__tests__\//.test(path) || /\.(test|spec)\.[cm]?[jt]sx?$/.test(path);

const pathOfSymbol = (id: string) => {
  const hash = id.indexOf('#');
  return hash === -1 ? id : id.slice(0, hash);
};

export const emptyCounts = (): ResolutionCounts => ({
  total: 0,
  SEMANTIC: 0,
  SYNTACTIC: 0,
  UNRESOLVED: 0,
  EXTERNAL: 0,
  byReason: Object.fromEntries(UNRESOLVED_REASONS.map((r) => [r, 0])) as Record<
    UnresolvedReason,
    number
  >,
});

export function addTo(
  counts: ResolutionCounts,
  resolution: SiteResolution,
  reason: UnresolvedReason | null,
): void {
  counts.total += 1;
  counts[resolution] += 1;
  if (resolution === 'UNRESOLVED' && reason) counts.byReason[reason] += 1;
}

export const internalTotal = (c: ResolutionCounts) => c.SEMANTIC + c.SYNTACTIC + c.UNRESOLVED;
const ratio = (n: number, d: number) => (d === 0 ? 0 : n / d);
export const round4 = (x: number) => Math.round(x * 10_000) / 10_000;

/** UNRESOLVED / in-repo for one set of counts (0 when there are none). */
export const unresolvedRateOf = (c: ResolutionCounts) =>
  round4(ratio(c.UNRESOLVED, internalTotal(c)));

export function summarize(
  files: readonly FileSites[],
  classified: readonly ClassifiedSite[],
  filesTooLarge = 0,
): ResolutionMetrics {
  const counts = emptyCounts();
  const byShape: Record<string, ResolutionCounts> = {};
  const byKind = { call: 0, new: 0, jsx: 0 };
  const byFileClass = { source: emptyCounts(), test: emptyCounts() };
  for (const c of classified) {
    addTo(counts, c.resolution, c.reason);
    addTo(
      isTestPath(pathOfSymbol(c.site.enclosing)) ? byFileClass.test : byFileClass.source,
      c.resolution,
      c.reason,
    );
    byShape[c.site.shape] ??= emptyCounts();
    addTo(byShape[c.site.shape]!, c.resolution, c.reason);
    byKind[c.site.kind] += 1;
  }
  const internal = internalTotal(counts);
  return {
    files: files.length + filesTooLarge,
    filesTooLarge,
    filesWithSyntaxErrors: files.filter((f) => f.errorNodes > 0).length,
    symbols: files.reduce((n, f) => n + f.declarations.length, 0),
    callSites: classified.length,
    byKind,
    routes: files.reduce((n, f) => n + f.routes.length, 0),
    dynamicImports: {
      literal: files.reduce(
        (n, f) => n + f.dynamicImports.filter((d) => d.literal !== null).length,
        0,
      ),
      computed: files.reduce(
        (n, f) => n + f.dynamicImports.filter((d) => d.literal === null).length,
        0,
      ),
    },
    counts,
    unresolvedRate: round4(ratio(counts.UNRESOLVED, internal)),
    semanticRate: round4(ratio(counts.SEMANTIC, internal)),
    syntacticRate: round4(ratio(counts.SYNTACTIC, internal)),
    externalShare: round4(ratio(counts.EXTERNAL, counts.total)),
    byShape: Object.fromEntries(Object.entries(byShape).sort(([a], [b]) => compareStrings(a, b))),
    byFileClass,
  };
}

/** Most frequent receivers/roots among UNRESOLVED sites (`prisma` in `prisma.user.findMany()`). Diagnostic. */
export function topUnresolvedRoots(
  classified: readonly ClassifiedSite[],
  n = 15,
): { root: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const c of classified) {
    if (c.resolution !== 'UNRESOLVED') continue;
    const root =
      c.site.rootKind === 'this'
        ? `this.${c.site.callee.split('.')[1] ?? ''}`
        : (c.site.rootName ?? `(${c.site.shape})`);
    counts.set(root, (counts.get(root) ?? 0) + 1);
  }
  return [...counts]
    .map(([root, count]) => ({ root, count }))
    .sort((a, b) => b.count - a.count || compareStrings(a.root, b.root))
    .slice(0, n);
}

export interface AreaBreakdown {
  /** First two path segments (`packages/react-query`, `examples/react`); one segment for root files. */
  area: string;
  inRepo: number;
  unresolved: number;
  /** Most frequent reason among the area's UNRESOLVED sites. */
  topReason: UnresolvedReason | null;
}

/** UNRESOLVED sites grouped by directory area, largest first. Diagnostic; carries no source text. */
export function unresolvedByArea(classified: readonly ClassifiedSite[], n = 12): AreaBreakdown[] {
  const areas = new Map<
    string,
    { inRepo: number; unresolved: number; reasons: Map<UnresolvedReason, number> }
  >();
  for (const c of classified) {
    if (c.resolution === 'EXTERNAL') continue;
    const path = pathOfSymbol(c.site.enclosing);
    const segments = path.split('/');
    const area = segments.length > 1 ? segments.slice(0, 2).join('/') : path;
    const entry = areas.get(area) ?? { inRepo: 0, unresolved: 0, reasons: new Map() };
    entry.inRepo += 1;
    if (c.resolution === 'UNRESOLVED' && c.reason) {
      entry.unresolved += 1;
      entry.reasons.set(c.reason, (entry.reasons.get(c.reason) ?? 0) + 1);
    }
    areas.set(area, entry);
  }
  return [...areas]
    .map(([area, e]) => ({
      area,
      inRepo: e.inRepo,
      unresolved: e.unresolved,
      topReason:
        [...e.reasons].sort((a, b) => b[1] - a[1] || compareStrings(a[0], b[0]))[0]?.[0] ?? null,
    }))
    .sort((a, b) => b.unresolved - a.unresolved || compareStrings(a.area, b.area))
    .slice(0, n);
}
