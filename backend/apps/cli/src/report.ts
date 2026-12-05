// Rendering of `ahal analyze`: a deterministic report (JSON or text) from an AnalyzeRepoResult.
// Timings are not part of the report (they differ run to run); callers print them separately.
import { canonicalJson } from '@ahal/core-graph';
import type { ImpactEvidence, ImpactItem } from '@ahal/core-impact';
import type { AnalyzeRepoResult, AnalyzeStageTimings } from '@ahal/indexer';

/** The deterministic part of the result: same repository, base and head → byte-identical JSON. */
export function reportJson(r: AnalyzeRepoResult): string {
  return canonicalJson({
    baseSha: r.baseSha,
    headSha: r.headSha,
    impact: r.impact,
    stats: {
      diffFiles: r.stats.diffFiles,
      base: indexStats(r.stats.base),
      head: indexStats(r.stats.head),
    },
  });
}

const indexStats = (s: AnalyzeRepoResult['stats']['base']) => ({
  sourceFiles: s.sourceFiles,
  symbols: s.symbols,
  edges: s.edges,
  unresolvedEdges: s.unresolvedEdges,
  semantic: s.scipRan && s.scipOk,
});

const where = (i: { file: string; line: number }) => `${i.file}:${i.line}`;

const arrow = (e: ImpactEvidence) =>
  `${e.from.symbol} → ${e.to.symbol} (${e.edgeKind}, ${e.resolution}, ${where(e.from)})`;

function itemLine(i: ImpactItem): string {
  const flags = [i.change ?? '', i.isPublicSurface ? 'public' : '', i.isTest ? 'test' : '']
    .filter(Boolean)
    .join(', ');
  return `${i.symbolId}  [${i.kind}]  ${where(i)}${flags ? `  (${flags})` : ''}`;
}

export function reportText(r: AnalyzeRepoResult): string {
  const { impact } = r;
  const lines: string[] = [
    `ahal analyze  ${r.baseSha.slice(0, 12)}..${r.headSha.slice(0, 12)}`,
    `${impact.stats.changedFiles} changed file(s), ${impact.stats.changedSymbols} changed symbol(s), ` +
      `${impact.stats.affectedSymbols} affected (max depth ${impact.stats.maxDepthReached}/${impact.stats.maxDepth})`,
    '',
    'Changed',
    ...(impact.changed.length ? impact.changed.map((i) => `  ${itemLine(i)}`) : ['  (none)']),
    '',
    'Affected',
  ];
  if (impact.affected.length === 0) lines.push('  (none)');
  for (const i of impact.affected) {
    lines.push(`  d${i.depth}  ${itemLine(i)}`);
    for (const e of i.evidence) lines.push(`        ${arrow(e)}`);
  }
  const u = impact.unresolved;
  lines.push('', `Not followed (UNRESOLVED): ${u.count}`);
  for (const [reason, n] of Object.entries(u.byReason)) if (n > 0) lines.push(`  ${reason}: ${n}`);
  for (const s of u.samples) lines.push(`  ${s.reason}  ${where(s)}  in ${s.symbol}`);
  return lines.join('\n');
}

const ms = (n: number) => `${n.toFixed(0)} ms`;

export function timingsText(t: AnalyzeStageTimings): string {
  const idx = (name: string, x: AnalyzeStageTimings['baseIndex']) =>
    `${name}: layout ${ms(x.layoutMs)}, install ${ms(x.installMs)}, scip ${ms(x.scipMs)}, read ${ms(x.readMs)}, parse ${ms(x.parseMs)} = ${ms(x.totalMs)}`;
  return [
    `timings: total ${ms(t.totalMs)}`,
    `  resolve ${ms(t.resolveMs)}, checkout ${ms(t.checkoutMs)}, diff ${ms(t.diffMs)}, impact ${ms(t.impactMs)}`,
    `  ${idx('base index', t.baseIndex)}`,
    `  ${idx('head refresh', t.headIndex)}`,
  ].join('\n');
}
