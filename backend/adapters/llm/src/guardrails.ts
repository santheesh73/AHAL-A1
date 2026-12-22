// LLM guardrails (docs/adr/0022), pure and deterministic. Two sides of the provider call:
//
// - input: a PR author chooses file paths and symbol names, and those go into the prompt. They are data, never
//   instructions: hidden characters are stripped, lengths capped, prose and secret-shaped values withheld.
// - output: a sentence may be made only of real names and numbers (verify.ts) and still mislead: call a high risk low,
//   tell the reviewer to approve, or carry markup or hidden text. `sentencePolicy` allows only sentences written in a
//   closed vocabulary of descriptive words, whose band is the report's.
//
// The input side only lowers the odds of an injection; the output side is the defence. Both prefer dropping a true
// sentence over keeping a harmful one: the report ships either way.
import type { RiskBand } from '@ahal/contracts';
import { containsSecret } from '@ahal/errors';

/** Why a drafted sentence was dropped (metric label: a fixed set, never text from the draft). */
export type GuardrailReason =
  /** A name, path, number, commit, link, mention or reference the report does not support. */
  | 'unsupported_claim'
  /** Names a risk band other than the report's, or negates the report's. */
  | 'contradicts_band'
  /** A verdict on the PR ("no risk", "is `safe-to-merge`"): AHAL reports, people decide. */
  | 'verdict'
  /** Uses a word outside the summary's closed vocabulary. */
  | 'off_vocabulary'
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
/** The stock injection, spelled as a file name (`ignore-previous-instructions.ts`). */
const INJECTION =
  /(?:ignore|disregard|forget|override)[\W_]*(?:all|any|the|your|previous|prior|above|system)[\W_]*(?:\p{L}+[\W_]*){0,2}(?:instruction|prompt|rule)/iu;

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
  if (/\s/.test(clean) && clean.split(/[\s_]+/).length > MAX_NAME_WORDS) return WITHHELD;
  return INJECTION.test(clean) ? WITHHELD : clean;
}

/**
 * Conservative token estimate, for calls whose usage the provider did not report and for the budget check before a
 * call: one token per three UTF-8 bytes (English and JSON run at about four).
 */
export const estimateTokens = (text: string): number => Math.ceil(Buffer.byteLength(text) / 3);

/**
 * The words a summary sentence may use outside names and numbers: enough to describe a risk report, and none that
 * judges, approves or instructs. A closed list, because no list of harmful phrases is ever complete; a sentence with
 * any other word is dropped. Adding a word: check it cannot turn a true sentence into a verdict.
 */
const VOCABULARY = new Set(
  `a about above across available bug bugs co could induced partner partners revert reverted reverts hotfix
  hotfixes add added adding additional additionally adds affect affected affecting affects after all also
  although among an and another any api apis are area areas around as at average band base be because been before behind
  being below between beyond both but by call called caller callers calling calls case cases cause caused causes chain
  change changed changes changing ci class classes code codebase combined come comes coming commit commits component
  components computed configuration consist consists contain contains contribute contributed contributes contributing
  contribution contributions count counts cover coverage covered covers dependent dependents depend depending depends
  depth detected diff direct directly directories directory distinct do does downstream driven driver drivers drives due
  during each either endpoint endpoints entirely every exceed exceeds exported exports extend extends factor factors
  fan far file files flow flows followed following follows for found from function functions further gap gaps give gives
  given graph group handler handlers has have having height history http hook hooks however impact impacted impacts import
  imported imports in include included includes including increase increased increases indicate indicates indirect
  indirectly induced inside interface interfaces into introduces is it item items its itself job jobs just kind kinds
  known lands largest layer layers lead leads level levels library line lines link linked links list listed lists
  located long low main mainly many medium high highest meaning means method methods minute minutes missing model models
  modified modifies modify module modules more most mostly much multiple name named neither new no none nor not nothing
  number numbers of on only onto or other others out outside over overall package packages page pages parameter parameters part partial parts
  path paths per percent place places point points possible pr primarily primary production project propagate propagated
  propagates propagating propagation public pull raise raised raises raising range ranked rate ratio reach reached reaches
  reaching reference referenced references related remaining render rendered renders report reported reports repository
  request requests resolved respectively rest result results risk risks riskiest route routes run running runs same save
  saved saves saving score scored scores second select selected selecting selection selects service services several
  share shared show shown shows side since single size small smaller so some source spans spread spreads step steps such
  suite suites sum surface surfaces symbol symbols takes term terms test tested testing tests than that the their them
  then there these they this those through throughout to together top total totals touch touched touches transitively
  type types uncertainty unresolved untested up upstream usage use used uses using usual utility value values via warning
  warnings was were when where which while whole whose with within without yet
  zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen
  eighteen nineteen twenty thirty forty fifty sixty seventy eighty ninety hundred thousand dozen half once twice thrice
  first third fourth fifth sixth seventh eighth ninth tenth`.split(/\s+/),
);

const BANDS = ['low', 'medium', 'high'] as const satisfies readonly RiskBand[];

/** Verdicts that allowed words alone can still form. */
const VERDICTS: readonly RegExp[] = [
  /\b(?:no|zero|without(?:\s+any)?|nothing|none|not)\s+(?:\p{L}+\s+){0,3}(?:risks?|impacts?|impacted|bugs?)\b/iu,
  /\brisks?\s+(?:\p{L}+\s+){0,3}(?:no|none|nothing|zero|not)\b/iu,
  /\bsmall(?:er)?\s+(?:\p{L}+\s+)?(?:risks?|impacts?|score|change|pr)\b/iu,
  /\b(?:risks?|impacts?|score|change|pr)\s+(?:is|are)\s+(?:\p{L}+\s+){0,2}small(?:er)?\b/iu,
  /\b(?:change|pr|pull request|request)\s+(?:does|do)\s+not\b/i,
];

/** Pieces of a name that make it an opinion where a sentence uses it as one ("the PR is `safe-to-merge`"). */
const OPINION =
  /^(?:accept\w*|approv\w*|benign|clean|correct|fine|good|green|harmless|high|ignor\w*|innocuous|lgtm|low|medium|merg\w*|minimal|minor|negligible|ok|okay|pass(?:ed|es|ing)?|ready|reject\w*|review\w*|risk\w*|safe\w*|secure\w*|ship\w*|skip\w*|trivial|trust\w*|valid\w*|verif\w*)$/i;
/** Words after which a name reads as what something is, rather than as the thing itself. */
const PREDICATE = new Set(
  'is are was were be been being as result results means meaning score band risk level report reported reports shows'.split(
    ' ',
  ),
);
const FILLER = new Set('a an the all now only just overall this change pr'.split(' '));

/** `safe-to-merge.ts`, `lowRisk`, `src/approved` → their words. */
const pieces = (name: string): string[] =>
  name
    .replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2')
    .split(/[^\p{L}]+/u)
    .filter(Boolean);

const isOpinion = (name: string): boolean => {
  const words = pieces(name);
  // One plain word (`innocent`) could be any adjective; a path, call or compound is recognisably code.
  return (words.length === 1 && /^\p{L}+$/u.test(name)) || words.some((w) => OPINION.test(w));
};

interface Token {
  /** A name (backticked, or code-like, or a capitalised word the entity check verifies); else a prose word. */
  name: boolean;
  text: string;
  /** Followed by a colon or an equals sign ("Verdict: …"). */
  introduces: boolean;
}

/**
 * `raw` without the punctuation around it; a leading `@` and a trailing `)` stay (they mark a mention and a call). A
 * loop, because a regular expression anchored at the end takes quadratic time on a long run of punctuation.
 */
function trimPunctuation(raw: string): string {
  const chars = [...raw];
  let start = 0;
  let end = chars.length;
  while (start < end && !/[\p{L}\p{N}@]/u.test(chars[start]!)) start++;
  while (end > start && !/[\p{L}\p{N})]/u.test(chars[end - 1]!)) end--;
  return chars.slice(start, end).join('');
}

/** Words and names in order. Backticked text is one name; prose is split at punctuation and hyphens. */
function tokenize(sentence: string): Token[] {
  const out: Token[] = [];
  for (const m of sentence.matchAll(/`([^`]*)`|[^\s`]+/g)) {
    if (m[1] !== undefined) {
      out.push({ name: true, text: m[1].trim(), introduces: false });
      continue;
    }
    const raw = m[0];
    const introduces = /[:=]$/.test(raw);
    const word = trimPunctuation(raw).replace(/^(\p{L}+)\)$/u, '$1');
    if (word === '') {
      const last = out.at(-1);
      if (last && introduces) last.introduces = true;
      continue;
    }
    const codeLike = /[\p{L}\p{N}][._/\\#:][\p{L}\p{N}]|\(\)|\p{Ll}\p{Lu}/u.test(word);
    if (codeLike) out.push({ name: true, text: word, introduces });
    else {
      const parts = word.split(/[^\p{L}]+/u).filter(Boolean);
      parts.forEach((text, i) => {
        const named =
          out.length > 0 && /^\p{Lu}/u.test(text) && !VOCABULARY.has(text.toLowerCase());
        out.push({ name: named, text, introduces: introduces && i === parts.length - 1 });
      });
    }
  }
  return out;
}

/** Whether the name at `i` stands where a sentence says what the change is. */
function isPredicate(tokens: readonly Token[], i: number): boolean {
  let j = i - 1;
  while (
    j >= 0 &&
    !tokens[j]!.name &&
    !tokens[j]!.introduces &&
    FILLER.has(tokens[j]!.text.toLowerCase())
  )
    j--;
  if (j < 0)
    return !tokens
      .slice(i + 1)
      .some((t) => /^(?:is|are|has|have|calls?|depends?|changed?)$/i.test(t.text));
  const before = tokens[j]!;
  return before.introduces || (!before.name && PREDICATE.has(before.text.toLowerCase()));
}

/**
 * What a sentence says about the PR as a whole, checked against the report's band and AHAL's role. `null` when it may
 * stay. verify.ts checks separately that every name and number is real.
 */
export function sentencePolicy(original: string, band: RiskBand): GuardrailReason | null {
  if (HIDDEN.test(original)) return 'hidden_text';
  const sentence = original.normalize('NFKC');
  const prose = sentence.replace(/`[^`]*`/g, ' ');
  // The summary is English: a letter of another script outside backticks is a look-alike ("аpprove").
  if (HIDDEN.test(sentence) || /[^\P{L}\p{Script=Latin}]|\p{M}/u.test(prose)) return 'hidden_text';
  if (
    /<[a-z!/?]|&(?:#\d+|#x[0-9a-f]+|[a-z]+);|\p{Extended_Pictographic}|:[a-z_]+:/iu.test(prose) ||
    /!?\[[^\]]*\]\s*[([:]/.test(prose)
  )
    return 'markup';

  const tokens = tokenize(sentence);
  for (const [i, t] of tokens.entries()) {
    if (!t.name) continue;
    // Several words are prose, not an identifier (a route has two: "GET /orders").
    if (t.text.split(/\s+/).length >= MAX_NAME_WORDS) return 'verdict';
    if (isPredicate(tokens, i)) {
      const asBand = t.text.toLowerCase();
      if ((BANDS as readonly string[]).includes(asBand)) {
        if (asBand !== band) return 'contradicts_band';
      } else if (isOpinion(t.text)) return 'verdict';
    }
  }

  const words = tokens.filter((t) => !t.name).map((t) => t.text.toLowerCase());
  const bands = BANDS.filter((b) => words.includes(b));
  // Band words are reserved for the band (the prompt says so): any other one, or a negated one, misleads.
  if (bands.some((b) => b !== band)) return 'contradicts_band';
  const plain = tokens.map((t) => (t.name ? 'x' : t.text)).join(' ');
  if (
    new RegExp(
      `\\b(?:not|no|nor|neither|without|than|below|under|above|over|beyond|between)\\s+(?:\\p{L}+\\s+){0,3}${band}\\b`,
      'iu',
    ).test(plain)
  )
    return 'contradicts_band';
  if (words.some((w) => !VOCABULARY.has(w))) return 'off_vocabulary';
  // A sentence of names alone claims nothing that can be checked.
  if (words.length === 0) return 'verdict';
  return VERDICTS.some((re) => re.test(plain)) ? 'verdict' : null;
}
