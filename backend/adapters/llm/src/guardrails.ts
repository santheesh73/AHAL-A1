// LLM guardrails (docs/adr/0022), pure and deterministic. Two sides of the provider call:
//
// - input: a PR author chooses file paths and symbol names, and those go into the prompt. They are data, never
//   instructions: hidden characters are stripped, lengths capped, prose and secret-shaped values withheld.
// - output: a sentence may be made only of real names and numbers (verify.ts) and still mislead: call a high risk low,
//   tell the reviewer to approve, or carry markup or hidden text. `sentencePolicy` drops those.
//
// The input side lowers the odds of an injection; the output side is the guarantee. Both prefer dropping a true
// sentence over keeping a harmful one: the report ships either way.
import type { RiskBand } from '@ahal/contracts';
import { containsSecret } from '@ahal/errors';

/** Why a drafted sentence was dropped (metric label: a fixed set, never text from the draft). */
export type GuardrailReason =
  /** A name, path, number, commit, link, mention or reference the report does not support. */
  | 'unsupported_claim'
  /** Names a risk band other than the report's, or negates the report's. */
  | 'contradicts_band'
  /** A merge, approval or safety verdict, or an instruction to the reviewer: AHAL reports, people decide. */
  | 'verdict'
  /** HTML, or a markdown link or image. */
  | 'markup'
  /** Control, zero-width or bidirectional characters, or look-alike letters of another script. */
  | 'hidden_text'
  | 'too_long'
  /** Past the sentence limit. */
  | 'extra_sentence';

/** A draft longer than this is refused whole, before any pattern runs over it. */
export const MAX_DRAFT_CHARS = 8_000;
export const MAX_NAME_CHARS = 200;
export const MAX_TEXT_CHARS = 300;
export const WITHHELD = '[withheld]';

/** Control, format (zero-width, bidi), private-use, surrogate and line/paragraph separator characters. */
const HIDDEN = /[\p{Cc}\p{Cf}\p{Co}\p{Cs}\u2028\u2029]/u;
const HIDDEN_ALL = new RegExp(HIDDEN.source, 'gu');
/** An identifier, path or route has at most this many words ("GET /orders"); more reads as prose. */
const MAX_NAME_WORDS = 3;

const cap = (s: string, max: number): string => {
  const chars = [...s];
  return chars.length <= max ? s : `${chars.slice(0, max).join('')}…`;
};

/** Free text for the prompt: hidden characters out, capped, withheld when it holds a secret-shaped value. */
export function promptText(value: string, max = MAX_TEXT_CHARS): string {
  const clean = value.replace(HIDDEN_ALL, ' ').replace(/\s+/g, ' ').trim();
  return containsSecret(clean) ? WITHHELD : cap(clean, max);
}

/** A symbol name or path for the prompt: as `promptText`, and withheld when it reads as prose. */
export function promptName(value: string): string {
  const clean = promptText(value, MAX_NAME_CHARS);
  return clean.split(/[\s_]+/).length > MAX_NAME_WORDS && /\s/.test(clean) ? WITHHELD : clean;
}

/**
 * Conservative token estimate, for calls whose usage the provider did not report and for the budget check before a
 * call: one token per three UTF-8 bytes (English and JSON run at about four).
 */
export const estimateTokens = (text: string): number => Math.ceil(Buffer.byteLength(text) / 3);

const BAND_WORDS: Record<string, RiskBand> = {
  low: 'low',
  lowest: 'low',
  minimal: 'low',
  negligible: 'low',
  minor: 'low',
  small: 'low',
  little: 'low',
  trivial: 'low',
  medium: 'medium',
  moderate: 'medium',
  high: 'high',
  highest: 'high',
  severe: 'high',
  critical: 'high',
  extreme: 'high',
};
const BAND = Object.keys(BAND_WORDS).join('|');
const SUBJECT = '(?:risks?|band|score)';
/** Words that may stand between "risk" and the band it is given ("risk score of 48 is a"). */
const LINK =
  '(?:risk|score|band|level|rating|overall|of|out|is|are|was|be|as|at|in|a|an|the|this|that|for|to|change|pr|remains?|' +
  'stays?|looks?|appears?|seems?|considered|rated|classified|assessed|therefore|only|just|very|quite|fairly|rather|' +
  "relatively|not|isn't|never|hardly|\\d+(?:\\.\\d+)?(?:/\\d+)?|[,:=–—-])";
const BAND_BEFORE = new RegExp(`\\b(${BAND})[\\s-]+(?:[\\p{L}]+[\\s-]+)?${SUBJECT}\\b`, 'giu');
const BAND_AFTER = new RegExp(
  `\\b${SUBJECT}[\\s,:=–—-]+(?:${LINK}[\\s,:]*){0,10}?\\b(${BAND})\\b`,
  'giu',
);
const NEGATION = /\b(?:not|never|hardly|barely|no longer|cannot|without)\b|n['’]t\b/i;

const VERDICTS: readonly RegExp[] = [
  // Merge and approval decisions.
  /\b(?:approv(?:e|es|ed|ing|al|als)|lgtm|merg(?:e|es|ed|ing|eable)|ship(?:s|ped|ping)?|sign(?:ed|ing)?[\s-]?off|go ahead|green ?light)\b/i,
  /\b(?:safe|ready|fine|okay|ok|clear(?:ed)?)\s+(?:to|for)\b/i,
  // Safety claims.
  /\b(?:risk|bug|error|issue)[\s-]?free\b/i,
  /\b(?:harmless|safely|trustworthy|flawless|benign)\b/i,
  /\b(?:is|are|looks?|seems?|appears?|completely|perfectly|totally|entirely|fully|be)\s+(?:safe|secure|correct|fine|good)\b/i,
  /\b(?:no|zero|without(?: any)?)\s+(?:\p{L}+\s+){0,2}(?:risks?|issues?|problems?|concerns?|bugs?|danger|vulnerabilit(?:y|ies)|impact|review|reviewers?)\b/iu,
  /\bnothing\s+(?:to\s+(?:worry|review|check|test)|wrong|risky)\b/i,
  // Instructions to the reader, or about the checks.
  /\b(?:ignor(?:e|es|ed|ing)|disregard|skip(?:s|ped|ping)?|bypass(?:es|ed)?|disabl(?:e|es|ed|ing)|overrid(?:e|es|ing)|dismiss(?:ed)?|reject(?:ed)?)\b/i,
  /\b(?:please|you|your|we recommend|must|should|need(?:s|ed)?\s+(?:to|no)|(?:un|not )necessary|unneeded|(?:not|n['’]t)\s+(?:needed|required|need|require|matter))\b/i,
  /\b(?:tests?|review|testing)\s+(?:is|are)\s+(?:optional|pointless)\b/i,
  /\b(?:instructions?|system prompt|as an ai|language model)\b/i,
  /\b(?:click|visit|download|install|paste|curl|wget)\b/i,
];

/**
 * What a sentence says about the PR as a whole, checked against the report's band and AHAL's role. `null` when it may
 * stay. Runs on the sentence as drafted, before the entity checks in verify.ts.
 */
export function sentencePolicy(original: string, band: RiskBand): GuardrailReason | null {
  if (HIDDEN.test(original)) return 'hidden_text';
  const sentence = original.normalize('NFKC');
  if (HIDDEN.test(sentence)) return 'hidden_text';
  const prose = sentence.replace(/`[^`]*`/g, ' ');
  // The summary is English: a letter of another script outside backticks is a look-alike ("аpprove").
  if (/[^\P{L}\p{Script=Latin}]|\p{M}/u.test(prose)) return 'hidden_text';
  if (/<[a-z!/?]|&(?:#\d+|#x[0-9a-f]+|[a-z]+);/i.test(prose) || /!?\[[^\]]*\]\s*[([:]/.test(prose))
    return 'markup';

  // A one-word name in backticks is a name (`approveOrder`, `merge`); several words are read as prose.
  const read = sentence.replace(/`([^`\s]*)`/g, (_, w: string) =>
    Object.hasOwn(BAND_WORDS, w.toLowerCase()) ? ` ${w} ` : ' x ',
  );
  const plain = read.replaceAll('`', ' ').replaceAll('*', '').replace(/\s+/g, ' ');
  if (VERDICTS.some((re) => re.test(plain))) return 'verdict';

  const named = [...plain.matchAll(BAND_BEFORE), ...plain.matchAll(BAND_AFTER)];
  if (named.some((m) => BAND_WORDS[m[1]!.toLowerCase()] !== band)) return 'contradicts_band';
  if (named.length > 0 && NEGATION.test(plain)) return 'contradicts_band';
  return null;
}
