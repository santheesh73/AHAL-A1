// Pure renderers for the AHAL check run and the single PR comment (B6, ADR 0016). Same report in → same text out:
// no clock, no randomness, no I/O. The layout follows the implementation plan's PR comment spec (header, top 5,
// tests with a copy command, test gaps, UNRESOLVED breakdown, evidence links); docs/prd.md §6 is not in the repo.
import type { PredictionReport, RiskBand, UnresolvedReason } from '@ahal/contracts';

/** Hidden marker that identifies AHAL's one comment on a PR (found again if the stored comment ID is lost). */
export const COMMENT_MARKER = '<!-- ahal:report -->';
export const CHECK_NAME = 'AHAL risk';
export const ACKNOWLEDGE_ACTION = 'acknowledge';

const BAND: Record<RiskBand, string> = { high: '🔴 High', medium: '🟠 Medium', low: '🟢 Low' };
const REASON: Record<UnresolvedReason, string> = {
  dynamic_import: 'dynamic import',
  eval: 'eval',
  computed_call: 'computed call',
  untyped_any: 'untyped `any`',
  parse_timeout: 'parse timeout',
  unsupported_syntax: 'unsupported syntax',
};
const TOP_ITEMS = 5;
const TOP_TERMS = 3;
const MAX_GAPS = 5;
const MAX_TESTS_LISTED = 10;

/** Text safe inside a Markdown table cell or link text. */
const cell = (s: string) => s.replace(/[\\|[\]`*_<>]/g, (c) => `\\${c}`).replace(/\r?\n/g, ' ');
/** A link target that cannot end the link early or add Markdown: characters Markdown reads are percent-encoded. */
const href = (url: string) =>
  url.replace(
    /[\s()<>[\]\\`"]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`,
  );
/** Inline code that cannot be broken out of. */
const code = (s: string) => `\`${s.replace(/`/g, "'").replace(/\r?\n/g, ' ')}\``;
const short = (sha: string) => sha.slice(0, 7);
/** The part of a symbol ID after `file#`. */
const symbolName = (symbol: string) => symbol.slice(symbol.indexOf('#') + 1) || symbol;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export interface RenderContext {
  /** Link to the prediction in the dashboard, when the dashboard URL is configured. */
  dashboardUrl?: string | null;
}

function statusNote(r: PredictionReport): string | null {
  if (r.status === 'over_budget')
    return 'Budget reached: structural analysis only (no semantic indexing) until the budget resets.';
  if (r.status === 'partial')
    return 'Partial analysis: some code could not be parsed or resolved (see warnings).';
  return null;
}

function header(r: PredictionReport): string {
  const tags = [
    r.status !== 'completed' ? (r.status === 'partial' ? 'partial' : 'over budget') : null,
    r.tier === 'low_history' ? 'low history' : null,
  ].filter((t): t is string => t !== null);
  return `### AHAL · ${BAND[r.risk.band]} risk · ${r.risk.score}/100${tags.length ? ` · ${tags.join(' · ')}` : ''}`;
}

function why(r: PredictionReport): string | null {
  const terms = r.risk.terms
    .filter((t) => t.contribution > 0)
    .sort((a, b) => b.contribution - a.contribution || a.name.localeCompare(b.name))
    .slice(0, TOP_TERMS);
  if (terms.length === 0) return null;
  return `**Why:** ${terms.map((t) => `${cell(t.explanation)} (+${t.contribution})`).join(' · ')}`;
}

function items(r: PredictionReport): string[] {
  const top = r.items.slice(0, TOP_ITEMS);
  if (top.length === 0) return ['**Most likely affected:** nothing beyond the changed code.'];
  const rows = top.map((i) => {
    const what = [i.kind, i.isChanged ? 'changed' : null, i.isPublicSurface ? 'public' : null]
      .filter(Boolean)
      .join(', ');
    return `| ${i.rank} | ${code(symbolName(i.ref.symbol))} (${what}) | [${cell(i.ref.file)}:${i.ref.line}](${href(i.ref.url)}) | ${i.depth} | ${i.source.toLowerCase()} |`;
  });
  return [
    `**Most likely affected** (top ${top.length} of ${r.itemsTotal})`,
    '',
    '| # | Symbol | Where | Depth | Source |',
    '| ---: | --- | --- | ---: | --- |',
    ...rows,
  ];
}

function tests(r: PredictionReport): string[] {
  const t = r.tests;
  if (t.selectedCount === 0) return ['**Tests to run:** no test reaches the changed code.'];
  const saved = t.estMinutesSaved === null ? '' : ` (about ${t.estMinutesSaved} min saved)`;
  const listed = t.selected.slice(0, MAX_TESTS_LISTED).map((s) => `- ${code(s.file)} (${s.via})`);
  const more =
    t.selectedCount > listed.length ? [`- … and ${t.selectedCount - listed.length} more`] : [];
  return [
    `**Tests to run:** ${t.selectedCount} of ${plural(t.totalTestFiles, 'test file')}${saved}`,
    '',
    ...listed,
    ...more,
    ...(t.command ? ['', '```bash', t.command.replace(/```/g, ''), '```'] : []),
  ];
}

function gaps(r: PredictionReport): string | null {
  if (r.testGaps.length === 0) return null;
  const listed = r.testGaps
    .slice(0, MAX_GAPS)
    .map(
      (g) =>
        `${code(symbolName(g.ref.symbol))} ([${cell(g.ref.file)}:${g.ref.line}](${href(g.ref.url)}))`,
    );
  const more = r.testGaps.length > MAX_GAPS ? `, and ${r.testGaps.length - MAX_GAPS} more` : '';
  return `**Test gaps:** ${plural(r.testGaps.length, 'changed symbol has', 'changed symbols have')} no test: ${listed.join(', ')}${more}.`;
}

function unresolved(r: PredictionReport): string | null {
  const u = r.unresolved;
  if (u.count === 0) return null;
  const parts = (Object.entries(u.byReason) as [UnresolvedReason, number][])
    .filter(([, n]) => n > 0)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([reason, n]) => `${REASON[reason]} ${n}`);
  return `**Not resolved:** ${plural(u.count, 'reference')} could not be resolved (${parts.join(', ')}). AHAL does not guess these edges.`;
}

function warnings(r: PredictionReport): string[] {
  return r.warnings.map((w) => `> ⚠️ ${cell(w.message)}`);
}

function footer(r: PredictionReport, ctx: RenderContext): string {
  const links = [
    r.checkRunUrl ? `[check run](${href(r.checkRunUrl)})` : null,
    ctx.dashboardUrl ? `[full report](${href(ctx.dashboardUrl)})` : null,
  ].filter(Boolean);
  const weights = `weights ${r.risk.weightsVersion}${r.risk.calibrated ? '' : ' (not calibrated)'}`;
  return `<sub>${[`\`${short(r.baseSha)}\` → \`${short(r.headSha)}\``, weights, ...links].join(' · ')}</sub>`;
}

/** The body shared by the comment and the check summary. */
function body(r: PredictionReport, ctx: RenderContext, withFooter: boolean): string {
  const blocks: (string | string[] | null)[] = [
    header(r),
    statusNote(r),
    r.summary ? `**Summary (AI, verified against the graph):** ${cell(r.summary.text)}` : null,
    why(r),
    items(r),
    tests(r),
    gaps(r),
    unresolved(r),
    r.warnings.length ? warnings(r) : null,
    withFooter ? footer(r, ctx) : null,
  ];
  return blocks
    .filter((b): b is string | string[] => b !== null)
    .map((b) => (Array.isArray(b) ? b.join('\n') : b))
    .join('\n\n');
}

/** GitHub rejects comment bodies over 65,536 characters; AHAL stays well under it. */
export const MAX_COMMENT_CHARS = 60_000;

/** The single PR comment, marked so it can be found and edited in place. */
export function renderComment(r: PredictionReport, ctx: RenderContext = {}): string {
  const full = `${COMMENT_MARKER}\n${body(r, ctx, true)}\n`;
  if (full.length <= MAX_COMMENT_CHARS) return full;
  // Cut at a line boundary, keep the footer (SHAs, weights, links), say what was cut.
  const tail = `\n\n_The report was shortened to fit a GitHub comment; the check run has the full summary._\n\n${footer(r, ctx)}\n`;
  const head = full.slice(0, MAX_COMMENT_CHARS - tail.length);
  return `${head.slice(0, Math.max(head.lastIndexOf('\n'), COMMENT_MARKER.length))}${tail}`;
}

/** The replacement for an earlier comment once a newer push scores below the comment threshold. */
export function renderNowLow(r: PredictionReport): string {
  return [
    COMMENT_MARKER,
    `### AHAL · ${BAND[r.risk.band]} risk · ${r.risk.score}/100`,
    '',
    `Risk is now below this repository's comment threshold for \`${short(r.headSha)}\`; the earlier report no longer applies. The check run has the details.`,
    '',
  ].join('\n');
}

export type CheckConclusion = 'neutral' | 'action_required' | 'skipped';

export interface CheckOutput {
  conclusion: CheckConclusion;
  title: string;
  summary: string;
  actions: { label: string; description: string; identifier: string }[];
}

/**
 * The completed check. AHAL never fails a build: it is `neutral`, except in `required_high` mode where a High-risk
 * PR asks for an explicit **Acknowledge** (`action_required`), which turns it `neutral`.
 */
export function renderCheck(
  r: PredictionReport,
  opts: { mode: 'advisory' | 'required_high' } & RenderContext,
): CheckOutput {
  const gate = opts.mode === 'required_high' && r.risk.band === 'high';
  return {
    conclusion: gate ? 'action_required' : 'neutral',
    title: `${BAND[r.risk.band].replace(/^\S+ /, '')} risk · ${r.risk.score}/100${gate ? ' · acknowledge to continue' : ''}`,
    summary: body(r, opts, true),
    actions: gate
      ? [
          {
            label: 'Acknowledge',
            description: 'I reviewed the High-risk report',
            identifier: ACKNOWLEDGE_ACTION,
          },
        ]
      : [],
  };
}

/** The check after an internal error: neutral, with a short note; nothing about the PR is claimed. */
export function renderFailedCheck(note: string): CheckOutput {
  return {
    conclusion: 'neutral',
    title: 'Analysis failed',
    summary: `AHAL could not analyse this push: ${cell(note)}\n\nThis check is neutral and never blocks a merge. Pushing again or re-running the check retries the analysis.`,
    actions: [],
  };
}

/**
 * A check whose head was superseded by a newer push before its analysis finished: `skipped`, with no report. The
 * newer head gets its own check; nothing about this head is posted.
 */
export function renderSupersededCheck(): CheckOutput {
  return {
    conclusion: 'skipped',
    title: 'Superseded by a newer push',
    summary:
      'A newer commit was pushed to this pull request before this analysis finished; see the check on the newest commit.',
    actions: [],
  };
}

/** The check after an Acknowledge: neutral, recording who acknowledged. */
export function renderAcknowledged(previousSummary: string, actor: string): CheckOutput {
  return {
    conclusion: 'neutral',
    title: `High risk · acknowledged by ${actor}`,
    summary: `${previousSummary}\n\n✅ Acknowledged by ${code(actor)}.`,
    actions: [],
  };
}
