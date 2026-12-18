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
// It cannot check what a sentence says about a real entity ("has no tests" when it has one): the prompt carries the
// facts and the sentence count is capped; the entity check is the guarantee (ADR 0020).
import type {
  GraphResponse,
  PredictionReport,
  PredictionSummary,
  SymbolRef,
} from '@ahal/contracts';

export interface VerificationResult {
  /** null when no sentence survived verification. */
  summary: PredictionSummary | null;
  dropped: { sentence: string; reason: string }[];
}

/** At most this many sentences are kept (the prompt asks for three). */
export const MAX_SUMMARY_SENTENCES = 3;
/** A longer sentence is dropped: a summary sentence has no reason to be this long. */
export const MAX_SENTENCE_CHARS = 400;

const SOURCE_EXT = /\.(?:[cm]?[jt]sx?|json|ya?ml|md|css|scss|html|vue|svelte)$/i;

/** Capitalised words that are ordinary prose in a risk summary, not claims. */
const PROSE = new Set(
  [
    'AHAL',
    'PR',
    'CI',
    'API',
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

/** The first claim in a sentence that the report and graph do not support, or null. */
function unsupportedClaim(sentence: string, allowed: Allowed): string | null {
  if (sentence.length > MAX_SENTENCE_CHARS) return 'sentence too long';
  if (/https?:\/\/|www\./i.test(sentence)) return 'contains a URL';
  // Rendered into the PR comment: an @mention would notify someone, #123 would link an issue or PR.
  if (/(?:^|[^\w`])@[A-Za-z0-9][\w-]*/.test(sentence)) return 'mentions a user or team';
  if (/(?:^|[^\w&`])#\d+/.test(sentence)) return 'references an issue or pull request';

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
    // Commit SHAs.
    if (/^[0-9a-f]{7,40}$/i.test(w) && /[a-f]/i.test(w) && /\d/.test(w)) {
      if (!allowed.shas.some((s) => s.startsWith(w.toLowerCase()))) return `unknown commit ${w}`;
      continue;
    }
    const isPath = /[\w@.-]\/[\w@.-]/.test(w) || SOURCE_EXT.test(w);
    const isCode =
      /^[a-z][a-z0-9]*[A-Z]\w*(\(\))?$/.test(w) || // camelCase
      /^[A-Z][a-z0-9]+[A-Z]\w*(\(\))?$/.test(w) || // PascalCase with an inner capital
      /^\w*[a-z0-9]_[a-z0-9]\w*$/i.test(w) || // snake_case
      /^[A-Za-z_$][\w$]*(\.[A-Za-z_$][\w$]*)+(\(\))?$/.test(w) || // dotted.name
      /^[A-Za-z_$][\w$]*\(\)$/.test(w); // call()
    if (isPath || isCode) {
      const why = checkName(w, allowed);
      if (why) return why;
      continue;
    }
    // A capitalised word mid-sentence (not after a colon) may be a made-up type or component.
    const prev = i > 0 ? words[i - 1]! : '';
    if (
      i > 0 &&
      /^[A-Z]/.test(w) &&
      !/[:.]$/.test(prev) &&
      !PROSE.has(w) &&
      /^[A-Za-z]+$/.test(w)
    ) {
      if (!allowed.names.has(w)) return `unknown name "${w}"`;
      continue;
    }
  }

  // Numbers in digits (outside names, which were checked as wholes) and in words.
  for (const m of rest.matchAll(/(?<![\w.#/-])(\d+(?:[.,]\d+)*)(?![\w/])/g)) {
    const n = Number(m[1]!.replace(/,(?=\d{3}\b)/g, ''));
    const why = checkNumber(n, allowed);
    if (why) return why;
  }
  for (const m of rest.matchAll(NUMBER_WORD)) {
    const word = m[1]!.toLowerCase();
    // "one of the …" / "a single …" read as counts; they are checked like any other number.
    const why = checkNumber(NUMBER_WORDS[word]!, allowed);
    if (why) return `${why} (${word})`;
  }
  return null;
}

/**
 * Keeps only sentences whose every symbol, file and number is present in the report or graph (hard rule 3), at most
 * three. Must drop 100 % of seeded fake symbols, paths and numbers (B10 done-when; see verify.test.ts).
 */
export function verifySummaryAgainstGraph(
  draft: string,
  report: PredictionReport,
  graph: GraphResponse,
): VerificationResult {
  const allowed = allowedSets(report, graph);
  const kept: string[] = [];
  const dropped: VerificationResult['dropped'] = [];
  for (const sentence of splitSentences(draft)) {
    const reason =
      kept.length >= MAX_SUMMARY_SENTENCES
        ? 'more than three sentences'
        : unsupportedClaim(sentence, allowed);
    if (reason) dropped.push({ sentence, reason });
    else kept.push(sentence);
  }
  return {
    summary: kept.length > 0 ? { text: kept.join(' '), verified: true } : null,
    dropped,
  };
}
