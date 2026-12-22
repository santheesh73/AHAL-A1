// The summary verifier (B10, hard rule 3): every sentence an LLM drafts is checked against the report and graph, and
// dropped if it names anything they do not contain. Pure and deterministic: same draft, report and graph → same
// result.
//
// What a sentence may claim, and how each claim is checked:
// - backticked text: a symbol (short, qualified or a dotted part), a file, a directory of a file, a test, a term name,
//   a warning code, a risk band, or a number from the report;
// - code-like tokens outside backticks: paths (a `/` or a source extension), camelCase, PascalCase, snake_case,
//   dotted names and calls (`foo()`): the same sets;
// - capitalised words that do not start the sentence (a bare `Invoice` may be a made-up class): the same sets, or a
//   short list of ordinary words;
// - numbers (digits, percentages, number words, ordinals): a number the report states;
// - commit SHAs: a prefix of the base or head SHA; URLs, @mentions and #123 references: never (the summary is
//   rendered into the PR comment, where they would link or notify).
//
// Then guardrails.ts drops sentences that contradict the risk band, use a word outside a closed descriptive vocabulary,
// or carry markup or hidden text (ADR 0022). Last, a claim about everything or nothing must be the report's
// own. What remains unchecked is a relation between real entities ("`a` calls `b`"): the prompt carries the facts and the sentence count is capped (ADR 0020).
import type {
  GraphResponse,
  PredictionReport,
  PredictionSummary,
  SymbolRef,
} from '@ahal/contracts';

import { MAX_DRAFT_CHARS, sentencePolicy, type GuardrailReason } from './guardrails.js';

export interface VerificationResult {
  /** null when no sentence survived verification. */
  summary: PredictionSummary | null;
  dropped: { sentence: string; reason: string; kind: GuardrailReason }[];
}

/** At most this many sentences are kept (the prompt asks for three). */
export const MAX_SUMMARY_SENTENCES = 3;
/** A longer sentence is dropped: a summary sentence has no reason to be this long. */
export const MAX_SENTENCE_CHARS = 400;

const SOURCE_EXT =
  /\.(?:[cm]?[jt]sx?|json|ya?ml|md|css|scss|html|vue|svelte|py|go|rs|java|rb|kt|swift|php|cs|c|h|cpp|sh|sql)$/i;

/** Capitalised words that are ordinary prose in a risk summary, not claims. */
const PROSE = new Set(
  [
    'AHAL',
    'PR',
    'CI',
    'API',
    'APIs',
    'HTTP',
    'REST',
    'GraphQL',
    'JavaScript',
    'TypeScript',
    'GitHub',
    'SCIP',
    'SZZ',
    'I',
    'OK',
  ].map((w) => w),
);

/** Ordinary words a sentence may start with; any other capitalised first word is checked like a name. */
const STARTERS = new Set(
  (
    'The This That These Those It Its A An Most Some All Both Each Every No None Only Also However Because Since ' +
    'While With Without In On At For From To Of By If When Here There We You Overall Risk Impact Change Changes ' +
    'Changed Test Tests Testing Selecting Running Score Depth History Uncertainty Size Public Fan Callers Nothing ' +
    'One Two Three Several Many Few Half First Second Third Together Otherwise Note Low Medium High Pull Selected Additionally Most These Every Reaches Usual'
  ).split(' '),
);

const NUMBER_WORDS: Record<string, number> = {
  zero: 0,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  sixteen: 16,
  seventeen: 17,
  eighteen: 18,
  nineteen: 19,
  twenty: 20,
  thirty: 30,
  forty: 40,
  fifty: 50,
  sixty: 60,
  seventy: 70,
  eighty: 80,
  ninety: 90,
  hundred: 100,
  thousand: 1000,
  dozen: 12,
  half: 0.5,
  single: 1,
  once: 1,
  twice: 2,
  thrice: 3,
  first: 1,
  second: 2,
  third: 3,
  fourth: 4,
  fifth: 5,
  sixth: 6,
  seventh: 7,
  eighth: 8,
  ninth: 9,
  tenth: 10,
};
const NUMBER_WORD = new RegExp(`\\b(${Object.keys(NUMBER_WORDS).join('|')})\\b`, 'gi');

interface Allowed {
  names: Set<string>;
  numbers: Set<string>;
  shas: string[];
}

const numKey = (n: number): string => String(Math.round(n * 100) / 100);

function addNumber(set: Set<string>, n: number | null | undefined): void {
  if (n === null || n === undefined || !Number.isFinite(n)) return;
  set.add(numKey(n));
  set.add(numKey(Math.round(n)));
  set.add(numKey(Math.round(n * 10) / 10));
}

function addPath(names: Set<string>, path: string): void {
  names.add(path);
  const parts = path.split('/');
  names.add(parts.at(-1)!);
  for (let i = 1; i < parts.length; i++) names.add(parts.slice(0, i).join('/'));
}

function addRef(names: Set<string>, ref: SymbolRef): void {
  addPath(names, ref.file);
  names.add(ref.symbol);
  const hash = ref.symbol.indexOf('#');
  if (hash < 0) return;
  const name = ref.symbol.slice(hash + 1);
  names.add(name);
  // Class.method → Class, method; "GET /orders" → GET, /orders.
  for (const part of name.split(/[.\s]+/)) if (part) names.add(part);
  const dotted = name.split('.');
  for (let i = 1; i < dotted.length; i++) names.add(dotted.slice(0, i).join('.'));
}

function allowedSets(report: PredictionReport, graph: GraphResponse): Allowed {
  const names = new Set<string>();
  const numbers = new Set<string>(['100']);
  for (const item of report.items) {
    addRef(names, item.ref);
    for (const e of item.evidence) {
      addRef(names, e.from);
      addRef(names, e.to);
    }
  }
  for (const g of report.testGaps) addRef(names, g.ref);
  for (const s of report.unresolved.samples) addRef(names, s.ref);
  for (const n of graph.nodes) {
    addRef(names, n.ref);
    names.add(n.label);
  }
  for (const t of report.tests.selected) {
    addPath(names, t.file);
    if (t.name) names.add(t.name);
  }
  for (const t of report.risk.terms) {
    names.add(t.name);
    addNumber(numbers, t.rawValue);
    addNumber(numbers, t.contribution);
    addNumber(numbers, t.normalized * 100);
    for (const m of t.explanation.matchAll(/\d+(?:\.\d+)?/g)) addNumber(numbers, Number(m[0]));
  }
  for (const w of report.warnings) names.add(w.code);
  names.add(report.risk.band);
  for (const n of [
    report.risk.score,
    report.itemsTotal,
    report.items.length,
    report.tests.selectedCount,
    report.tests.selected.length,
    report.tests.totalTestFiles,
    report.tests.estMinutesSaved,
    report.testGaps.length,
    report.unresolved.count,
    ...Object.values(report.unresolved.byReason).filter((v) => v > 0),
    report.warnings.length,
    report.prNumber,
    graph.nodes.length,
    graph.totalNodes,
    graph.edges.length,
  ])
    addNumber(numbers, n);
  return { names, numbers, shas: [report.baseSha, report.headSha] };
}

/** Sentences: split after . ! ? followed by whitespace (a decimal point or a file extension does not split). */
export function splitSentences(draft: string): string[] {
  return draft
    .replace(/\s+/g, ' ')
    .trim()
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

/** Surrounding punctuation off a word; a trailing call `()` stays (it marks code). */
const stripPunct = (t: string): string => {
  let w = t.replace(/^[("'[{<]+/, '');
  for (;;) {
    const next = w.endsWith('()') ? w : w.replace(/[)"'\]}>,;:!?.]$/, '');
    if (next === w) break;
    w = next;
  }
  // "foo())." → "foo()" handled above; "(foo())" → "foo()".
  return w.replace(/\(\)\)+$/, '()');
};

function checkName(token: string, allowed: Allowed): string | null {
  const t = token.replace(/\(\)$/, '');
  if (allowed.names.has(t)) return null;
  // A number in backticks is still a number.
  if (/^\d+(?:\.\d+)?%?$/.test(t)) return checkNumber(Number(t.replace('%', '')), allowed);
  return `unknown name "${token}"`;
}

function checkNumber(n: number, allowed: Allowed): string | null {
  return allowed.numbers.has(numKey(n)) ? null : `number ${numKey(n)} is not in the report`;
}

const CODE_PATTERNS = [
  /^\p{Ll}[\p{Ll}\p{N}]*\p{Lu}[\p{L}\p{N}_]*(\(\))?$/u, // camelCase
  /^\p{Lu}[\p{Ll}\p{N}]+\p{Lu}[\p{L}\p{N}_]*(\(\))?$/u, // PascalCase with an inner capital
  /^[\p{L}\p{N}]*[\p{L}\p{N}]_[\p{L}\p{N}][\p{L}\p{N}_]*$/u, // snake_case
  /^[\p{L}_$][\p{L}\p{N}_$]*(\.[\p{L}_$][\p{L}\p{N}_$]*)+(\(\))?$/u, // dotted.name
  /^[\p{L}_$][\p{L}\p{N}_$]*\(\)$/u, // call()
];

/** Digit runs in a word part, each checked as a number ("977ms", "3-977", "-977", "45%"). */
function checkDigits(part: string, allowed: Allowed): string | null {
  if (/\d[eE][+-]?\d/.test(part)) return `number ${part} in exponent form`;
  for (const m of part.matchAll(/\d+(?:[.,]\d+)*/g)) {
    const n = Number(m[0].replace(/,(?=\d{3}(?:\D|$))/g, '').replace(',', '.'));
    const why = checkNumber(n, allowed);
    if (why) return why;
  }
  return null;
}

/** One whitespace-separated word of a sentence (punctuation stripped). */
function checkWord(w: string, first: boolean, allowed: Allowed): string | null {
  if (allowed.names.has(w.replace(/\(\)$/, ''))) return null;
  // Commit SHAs: hex with a digit, or long enough to be one without.
  if (/^[0-9a-f]{7,40}$/i.test(w) && /[a-f]/i.test(w) && (/\d/.test(w) || w.length >= 10))
    return allowed.shas.some((s) => s.startsWith(w.toLowerCase())) ? null : `unknown commit ${w}`;
  // A ratio such as 48/100: numbers, not a path.
  if (/^\d+(?:\.\d+)?\/\d+$/.test(w)) return checkDigits(w, allowed);
  if (/[\p{L}\p{N}@._-]\/[\p{L}\p{N}@._-]/u.test(w) || SOURCE_EXT.test(w))
    return checkName(w, allowed);
  if (CODE_PATTERNS.some((re) => re.test(w))) return checkName(w, allowed);
  // Compound words: "Invoice-handler", "Invoice::charge", "Invoice#charge" — each part on its own.
  const parts = w.split(/::|[-#\u2010-\u2015]/).filter(Boolean);
  for (const [j, part] of parts.entries()) {
    if (allowed.names.has(part)) continue;
    if (parts.length > 1 && CODE_PATTERNS.some((re) => re.test(part))) {
      const why = checkName(part, allowed);
      if (why) return why;
      continue;
    }
    if (/\d/.test(part)) {
      const why = checkDigits(part, allowed);
      if (why) return why;
      continue;
    }
    // A capitalised word may be a made-up type or component, wherever it stands; a sentence may start with an
    // ordinary word.
    if (/^\p{Lu}/u.test(part) && /^[\p{L}]+$/u.test(part)) {
      if (PROSE.has(part) || (first && j === 0 && STARTERS.has(part))) continue;
      return `unknown name "${part}"`;
    }
  }
  return null;
}

/** The first claim in a sentence that the report and graph do not support, or null. */
function unsupportedClaim(original: string, allowed: Allowed): string | null {
  // Full-width digits and letters become ASCII, so "９７７" is checked as 977.
  const sentence = original.normalize('NFKC');
  if (/https?:\/\/|www\./i.test(sentence)) return 'contains a URL';
  // Rendered into the PR comment: an @mention would notify someone, #123 would link an issue or PR.
  if (/(?:^|[^\w`])@[A-Za-z0-9][\w-]*/.test(sentence)) return 'mentions a user or team';
  if (/(?:^|[^\w&`])#\d+/.test(sentence) || /\bGH-\d+/i.test(sentence))
    return 'references an issue or pull request';

  // Backticked claims, then the rest of the sentence without them.
  let rest = sentence;
  for (const m of sentence.matchAll(/`([^`]+)`/g)) {
    const why = checkName(m[1]!.trim(), allowed);
    if (why) return why;
    rest = rest.replace(m[0], ' ');
  }
  if (rest.includes('`')) return 'unbalanced backtick';

  const words = rest.split(/\s+/).filter(Boolean);
  for (const [i, raw] of words.entries()) {
    const w = stripPunct(raw);
    if (!w) continue;
    const why = checkWord(w, i === 0, allowed);
    if (why) return why;
  }

  // Number words ("forty", "third"): checked like digits.
  for (const m of rest.matchAll(NUMBER_WORD)) {
    const word = m[1]!.toLowerCase();
    // "one of the …" / "a single …" read as counts; they are checked like any other number.
    const why = checkNumber(NUMBER_WORDS[word]!, allowed);
    if (why) return `${why} (${word})`;
  }
  return null;
}

/** Words that claim something about everything or nothing, which only the report itself can say. */
const ABSOLUTE =
  /\b(?:all|any|both|each|either|entire(?:ly)?|every|fully|just|neither|no|none|nor|not|nothing|only|whole|without|yet|zero|0)\b/i;
/** Negations that admit a gap instead of denying one: a report never needs protecting from these. */
const ADMISSIONS = [
  /\b(?:has|have|had|with)\s+no\s+(?:direct\s+)?tests?\b(?!\s+gaps?)/gi,
  /\bwithout\s+(?:any\s+)?tests?\b(?!\s+gaps?)/gi,
  /\b(?:is|are)\s+not\s+(?:tested|covered)\b/gi,
  /\b(?:could\s+not\s+be|is\s+not|are\s+not)\s+resolved\b/gi,
  /\b(?:is|are)\s+not\s+in\s+(?:this|the)\s+(?:diff|change|pr)\b/gi,
];
const TESTED =
  /\b(?:is|are|was|were|has|have|had|with)\s+(?:\p{L}+\s+){0,3}(?:tested|covered|tests?|coverage)\b|\btests?\s+(?:cover|reach)/iu;
/** "The score is 48", "risk of 48/100". */
const SCORE = /\b(?:score|risk)\b\s*(?:is|was|of|at|equals|[:=(])\s*(\d+(?:\.\d+)?|[a-z]+)/gi;

const plainText = (s: string): string => s.replace(/`/g, '').replace(/\s+/g, ' ').toLowerCase();

/**
 * Whether a sentence of real names and numbers still contradicts the report: a wrong score, or a claim about
 * everything or nothing ("no callers are affected", "every change is tested"). Such a claim stays only in AHAL's own
 * words, a term's explanation, or when it admits a gap.
 */
function contradictsReport(sentence: string, report: PredictionReport): string | null {
  let rest = plainText(sentence.normalize('NFKC'));
  for (const m of rest.matchAll(SCORE)) {
    const n = /^\d/.test(m[1]!) ? Number(m[1]) : NUMBER_WORDS[m[1]!];
    if (n !== undefined && Math.abs(n - report.risk.score) > 0.5) return 'states another score';
  }
  for (const t of report.risk.terms)
    for (const part of plainText(t.explanation).split('; ')) rest = rest.replace(part, ' ');
  for (const re of ADMISSIONS) rest = rest.replace(re, ' ');
  if (ABSOLUTE.test(rest)) return 'claims something about everything or nothing';
  if (report.testGaps.length > 0 && TESTED.test(rest)) return 'claims tests despite test gaps';
  return null;
}

/** Why a sentence is dropped, or null when it is kept. */
function refuse(
  sentence: string,
  keptSoFar: number,
  report: PredictionReport,
  allowed: Allowed,
): { reason: string; kind: GuardrailReason } | null {
  if (keptSoFar >= MAX_SUMMARY_SENTENCES)
    return { reason: 'more than three sentences', kind: 'extra_sentence' };
  if (sentence.length > MAX_SENTENCE_CHARS)
    return { reason: 'sentence too long', kind: 'too_long' };
  const reason = unsupportedClaim(sentence, allowed);
  if (reason) return { reason, kind: 'unsupported_claim' };
  const policy = sentencePolicy(sentence, report.risk.band);
  if (policy) return { reason: `policy: ${policy}`, kind: policy };
  const contradiction = contradictsReport(sentence, report);
  return contradiction ? { reason: contradiction, kind: 'unsupported_claim' } : null;
}

/**
 * Keeps only sentences that pass the guardrail policy and whose every symbol, file and number is present in the report
 * or graph (hard rule 3), at most three. Must drop 100 % of seeded fake symbols, paths and numbers (B10 done-when; see verify.test.ts).
 */
export function verifySummaryAgainstGraph(
  draft: string,
  report: PredictionReport,
  graph: GraphResponse,
): VerificationResult {
  if (draft.length > MAX_DRAFT_CHARS)
    return {
      summary: null,
      dropped: [{ sentence: '', reason: 'draft too long', kind: 'too_long' }],
    };
  const allowed = allowedSets(report, graph);
  const kept: string[] = [];
  const dropped: VerificationResult['dropped'] = [];
  for (const sentence of splitSentences(draft)) {
    const why = refuse(sentence, kept.length, report, allowed);
    if (why) dropped.push({ sentence, ...why });
    else kept.push(sentence);
  }
  return {
    summary: kept.length > 0 ? { text: kept.join(' '), verified: true } : null,
    dropped,
  };
}
