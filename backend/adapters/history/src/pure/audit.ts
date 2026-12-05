// SZZ audit (pure): a deterministic sample of links exported for manual labelling, and agreement once labelled.
import type { BugLink } from './links.js';

/** FNV-1a (32 bit): a stable, dependency-free ordering key; not a security primitive. */
export function fnv1a(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

const linkKey = (l: BugLink) => `${l.method}|${l.fixSha}|${l.inducingSha}`;

/**
 * `n` links in a fixed pseudo-random order (by hash of the link, then key): the same links always give the same
 * sample, and no randomness is involved. `methods` restricts the sample (SZZ links by default).
 */
export function sampleLinks(
  links: readonly BugLink[],
  n: number,
  methods: readonly BugLink['method'][] = ['szz'],
): BugLink[] {
  return links
    .filter((l) => methods.includes(l.method))
    .map((l) => ({ l, key: linkKey(l), h: fnv1a(linkKey(l)) }))
    .sort((a, b) => a.h - b.h || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
    .slice(0, n)
    .map((x) => x.l);
}

export const AUDIT_COLUMNS = [
  'id',
  'method',
  'confidence',
  'fix_sha',
  'inducing_sha',
  'files',
  'issues',
  'fix_url',
  'inducing_url',
  'label',
  'note',
] as const;

/** Cells a spreadsheet would run as a formula (`=`, `+`, `-`, `@`, tab, CR first) get a leading `'`. */
const neutral = (v: string) => (/^[=+\-@\t\r]/.test(v) ? `'${v}` : v);
const quote = (raw: string) => {
  const v = neutral(raw);
  return /[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
};

export function toCsv(rows: readonly (readonly string[])[]): string {
  return `${rows.map((r) => r.map(quote).join(',')).join('\n')}\n`;
}

/** RFC 4180 CSV (quoted fields, doubled quotes, CRLF or LF). */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else field += ch;
  }
  if (field !== '' || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => !(r.length === 1 && r[0] === ''));
}

/** The audit sheet: one row per sampled link, `label` left empty for the human (`yes` / `no` / `unsure`). */
export function auditCsv(sample: readonly BugLink[], repoUrl: string | null): string {
  const url = (sha: string) => (repoUrl ? `${repoUrl}/commit/${sha}` : '');
  const rows = sample.map((l, i) => [
    String(i + 1),
    l.method,
    l.confidence,
    l.fixSha,
    l.inducingSha,
    l.files.join(' '),
    l.issueNumbers.join(' '),
    url(l.fixSha),
    url(l.inducingSha),
    '',
    '',
  ]);
  return toCsv([[...AUDIT_COLUMNS], ...rows]);
}

export interface AuditScore {
  rows: number;
  labelled: number;
  correct: number;
  incorrect: number;
  unsure: number;
  /** correct / (correct + incorrect); null when nothing is labelled yes/no. */
  agreement: number | null;
  /** The kickoff's bar: ≥ 0.9 on 100 links. */
  meetsTarget: boolean | null;
  status: 'pending_human_audit' | 'partially_labelled' | 'complete';
}

const YES = /^(y|yes|true|1|correct|tp)$/i;
const NO = /^(n|no|false|0|incorrect|fp)$/i;

export function scoreAudit(csv: string, target = 0.9): AuditScore {
  const [header, ...rows] = parseCsv(csv);
  const col = header?.indexOf('label') ?? -1;
  if (col < 0) throw new Error('audit CSV has no "label" column');
  let correct = 0;
  let incorrect = 0;
  let unsure = 0;
  for (const r of rows) {
    const v = (r[col] ?? '').trim();
    if (v === '') continue;
    if (YES.test(v)) correct++;
    else if (NO.test(v)) incorrect++;
    else unsure++;
  }
  const labelled = correct + incorrect + unsure;
  const decided = correct + incorrect;
  const agreement = decided === 0 ? null : correct / decided;
  return {
    rows: rows.length,
    labelled,
    correct,
    incorrect,
    unsure,
    agreement,
    meetsTarget: agreement === null ? null : agreement >= target,
    status:
      labelled === 0
        ? 'pending_human_audit'
        : labelled < rows.length
          ? 'partially_labelled'
          : 'complete',
  };
}
