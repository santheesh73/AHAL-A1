// Rendering a run: report.md (methodology, results, where AHAL loses, failures), prs.json and prs.csv.
// Pure and deterministic: timings and the completion time are written separately by the caller.
import { METHODS, type Method } from '../baselines/index.js';
import { CURVE_KS, type MethodSummary } from './metrics.js';
import type { BacktestRun } from './run.js';
import { cmp } from './util.js';

/** A copy of `value` with object keys sorted (byte order), recursively. */
export function sortKeys(value: unknown): unknown {
  return Array.isArray(value)
    ? value.map(sortKeys)
    : value !== null && typeof value === 'object'
      ? Object.fromEntries(
          Object.keys(value)
            .sort(cmp)
            .map((k) => [k, sortKeys((value as Record<string, unknown>)[k])]),
        )
      : value;
}

/** JSON with sorted keys, 2-space indent, final newline. */
export function stableJson(value: unknown): string {
  return `${JSON.stringify(sortKeys(value), null, 2)}\n`;
}

/** One line of canonical JSON (sorted keys, no whitespace, no newline): a JSONL row. */
export const jsonLine = (value: unknown): string => JSON.stringify(sortKeys(value));

const pct = (x: number) => `${(x * 100).toFixed(1)}`;
const iso = (unix: number) => new Date(unix * 1000).toISOString().slice(0, 10);

function table(rows: readonly MethodSummary[]): string[] {
  const head = `| Method | ${CURVE_KS.map((k) => `R@${k}`).join(' | ')} | P@10 | P@25 |`;
  const sep = `| --- | ${CURVE_KS.map(() => '---:').join(' | ')} | ---: | ---: |`;
  return [
    head,
    sep,
    ...rows.map(
      (m) =>
        `| ${m.method === 'ahal' ? '**ahal**' : m.method} | ${CURVE_KS.map((k) => pct(m.recall[k])).join(' | ')} | ${pct(m.precisionAt10)} | ${pct(m.precisionAt25)} |`,
    ),
  ];
}

/** Plain statements of every metric where some baseline beats AHAL. */
export function whereAhalLoses(rows: readonly MethodSummary[], scope: string): string[] {
  const ahal = rows.find((r) => r.method === 'ahal');
  if (!ahal || ahal.prs === 0) return [];
  const out: string[] = [];
  const metrics: [string, (m: MethodSummary) => number][] = [
    ...CURVE_KS.map(
      (k) =>
        [`recall@${k}`, (m: MethodSummary) => m.recall[k]] as [
          string,
          (m: MethodSummary) => number,
        ],
    ),
    ['precision@10', (m) => m.precisionAt10],
    ['precision@25', (m) => m.precisionAt25],
  ];
  for (const [name, get] of metrics) {
    const better = rows
      .filter((r) => r.method !== 'ahal' && get(r) > get(ahal))
      .sort((a, b) => get(b) - get(a) || cmp(a.method, b.method));
    if (better.length > 0)
      out.push(
        `- ${scope} ${name}: AHAL ${pct(get(ahal))} loses to ${better.map((b) => `${b.method} ${pct(get(b))}`).join(', ')}.`,
      );
  }
  return out;
}

export function renderMarkdown(run: BacktestRun, notes: readonly string[] = []): string {
  const { meta, summary: s } = run;
  const kind = meta.official ? 'OFFICIAL' : 'EXPLORATORY';
  const failed = run.prs.filter((p) => p.status === 'failed');
  const t1 = run.prs.filter((p) => p.t1 !== null);
  const losses = [
    ...whereAhalLoses(s.primary, 'Primary'),
    ...whereAhalLoses(s.beyondDiff, 'Beyond the diff'),
  ];
  const lines = [
    `# Backtest: ${meta.repo} (${kind})`,
    '',
    meta.official
      ? `Official run under the frozen preregistration \`${meta.preregistrationHash}\`.`
      : `> **Exploratory run.** The preregistration (\`${meta.preregistrationHash}\`) is not frozen; these numbers are not an official result and may not be published as one.`,
    '',
    `Run \`${run.runId}\` · repository ${meta.url} pinned at \`${meta.pin}\` · history mined to \`${meta.minedHead}\`.`,
    '',
    ...(meta.config.split === 'fit'
      ? [
          '> **Fit-window diagnostic.** PRs from the first ' +
            `${Math.round(meta.config.window.fitShare * 100)} % of the line, used only to diagnose an iteration; not an evaluation result.`,
          '',
        ]
      : []),
    '## Setup',
    '',
    '| | |',
    '| --- | --- |',
    `| Line | ${meta.window.lineLength} first-parent commits; evaluation window from position ${meta.window.evalStartSeq} (last ${Math.round((1 - meta.config.window.fitShare) * 100)} %) to ${iso(meta.window.maturityCutoff)} (${meta.config.window.maturityDays} days before the pin, ${iso(meta.window.pinCommittedAt)}) |`,
    `| PRs | ${meta.sample.eligible} code-changing PRs in the ${meta.config.split} window, ${meta.sample.labelled} with T2/T3 labels, ${meta.sample.sampled} sampled (FNV order), ${s.scored} scored, ${s.failed} failed |`,
    `| Indexing | SCIP ${meta.config.scip ? 'on' : 'off'}, dependencies ${meta.config.install ? 'installed' : 'not installed'} |`,
    `| Labels | T2 (SZZ fixes) ∪ T3 (reverts / hotfixes ≤ 14 days); file level; CI failures not available offline |`,
    `| T1 | ${t1.length} PRs sampled for mutation (${t1.filter((p) => p.t1!.status === 'ok').length} completed) |`,
    '',
    '## Results (primary: labels include the PR’s own files)',
    '',
    `Macro average over ${s.primary[0]?.prs ?? 0} PRs. R@k = recall at k files, P@k = precision at k (percent).`,
    '',
    ...table(s.primary),
    '',
    `**Stop rule** (AHAL recall@25 ≥ co-change + 5 points): AHAL ${pct(s.stopRule.ahal)}, co-change ${pct(s.stopRule.cochange)}, margin ${pct(s.stopRule.margin)} points → ${s.stopRule.triggered ? '**not met (triggered)**' : 'met'}.`,
    '',
    '## Beyond the diff (labels and rankings without the PR’s changed files)',
    '',
    `${s.beyondDiff[0]?.prs ?? 0} PRs have labels outside their own diff.`,
    '',
    ...table(s.beyondDiff),
    '',
    '## Where AHAL loses',
    '',
    ...(losses.length > 0 ? losses : ['- Nowhere on these metrics.']),
    '',
    '## Per tier',
    '',
    `### T2 — SZZ fixes (${s.t2[0]?.prs ?? 0} PRs)`,
    '',
    ...table(s.t2),
    '',
    `### T3 — reverts and hotfixes within 14 days (${s.t3[0]?.prs ?? 0} PRs)`,
    '',
    ...(s.t3[0]?.prs ? table(s.t3) : ['No sampled PR has a T3 label.']),
    '',
    `### T1 — mutation (${t1.length} PRs)`,
    '',
    ...(s.t1Structural[0]?.prs
      ? [
          'Structural labels (files on the path from a killing test to the mutant):',
          '',
          ...table(s.t1Structural),
          '',
        ]
      : []),
    s.testSelection
      ? `Test-selection recall ${pct(s.testSelection.recall)} % over ${s.testSelection.prs} PRs; CI time saved ${s.testSelection.ciTimeSaved === null ? 'unknown (no durations)' : `${pct(s.testSelection.ciTimeSaved)} %`}.`
      : 'No T1 test labels (no PR completed mutation with a killed mutant).',
    '',
    ...(t1.length > 0
      ? [
          '| PR | Status | Mutants | Killed | Survived | No coverage | Killing tests | Selected | Note |',
          '| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |',
          ...t1.map((p) => {
            const r = p.t1!;
            return `| \`${p.sha.slice(0, 10)}\` | ${r.status} | ${r.mutants.total} | ${r.mutants.killed} | ${r.mutants.survived} | ${r.mutants.noCoverage} | ${r.killingTests.length} | ${p.selectedTests.length} | ${(r.error ?? '').replace(/\|/g, '/').slice(0, 120)} |`;
          }),
          '',
        ]
      : []),
    '## Failures',
    '',
    ...(failed.length > 0
      ? failed.map((p) => `- \`${p.sha.slice(0, 12)}\`: ${(p.error ?? 'unknown').slice(0, 300)}`)
      : ['- None.']),
    '',
    '## Methodology',
    '',
    '- A PR is a first-parent commit; its base is the commit before it on the line. Predictions use only the base snapshot, the diff and history strictly before the base (hard rule 5; leakage-tested).',
    '- Every method ranks distinct TS/JS files; all are compared at the same k. Baselines: changed files (by lines changed); directory proximity; co-change partners (as of the base, by confidence then support); static impact (by depth). AHAL: the B4 report graph in rank order.',
    '- Labels: files touched by later fixes attributed to the PR (SZZ, keyword tiers), and by reverts / hotfixes within 14 days. See ADR 0015 and `evaluation/preregistration.md`.',
    ...notes.map((n) => `- ${n}`),
    '',
  ];
  return `${lines.join('\n')}\n`.replace(/\n{3,}/g, '\n\n');
}

const csvCell = (v: string | number | null) => {
  const s = v === null ? '' : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** One row per PR and method (primary and beyond-the-diff recall@25). */
export function renderCsv(run: BacktestRun): string {
  const header = [
    'sha',
    'pr',
    'status',
    'method',
    'labels',
    ...CURVE_KS.map((k) => `recall_at_${k}`),
    'precision_at_10',
    'precision_at_25',
    'beyond_diff_recall_at_25',
  ];
  const rows = run.prs.flatMap((p) =>
    METHODS.map((m: Method) => {
      const s = p.scores.primary?.[m];
      const b = p.scores.beyondDiff?.[m];
      return [
        p.sha,
        p.prNumber,
        p.status,
        m,
        p.labels.all.length,
        ...CURVE_KS.map((k) => (s ? s.recall[k] : null)),
        s ? s.precisionAt10 : null,
        s ? s.precisionAt25 : null,
        b ? b.recall[25] : null,
      ];
    }),
  );
  return `${[header, ...rows].map((r) => r.map(csvCell).join(',')).join('\n')}\n`;
}
