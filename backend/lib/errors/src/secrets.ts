// Secret shapes (docs/adr/0022): credentials recognised by their value, wherever they appear. Used by the logger (any
// log line) and by the LLM input guardrail. Every pattern is linear or bounded, and never consumes a quote or a
// backslash other than `\n`/`\r`, so scrubbing a serialized JSON line leaves valid JSON.

export const REDACTED = '[redacted]';

/** PEM body characters; line breaks raw or escaped, once per JSON nesting. */
const PEM_BODY = String.raw`(?:[A-Za-z0-9+/=\s:,-]|\\{1,8}[nr])`;
/**
 * A place a token can start: not inside a word, or after an escape that ends in a letter or digit (`\n`, `\u001b`,
 * `%3A`), since a log line is scrubbed after JSON escaping.
 */
const START = String.raw`(?:(?<![A-Za-z0-9])|(?<=\\[nrtbf])|(?<=\\u[0-9a-fA-F]{4})|(?<=%[0-9A-Fa-f]{2}))`;
const token = (body: string, flags = 'g') => new RegExp(START + body, flags);

const PATTERNS: readonly [RegExp, string][] = [
  // Private keys, complete or cut off.
  [
    new RegExp(
      `-----BEGIN [A-Z ]{0,30}PRIVATE KEY-----(?:${PEM_BODY}{0,10000}?-----END [A-Z ]{0,30}PRIVATE KEY-----|${PEM_BODY}{0,10000})`,
      'g',
    ),
    REDACTED,
  ],
  // GitHub tokens (classic, OAuth, user, server, refresh; fine-grained).
  [token('gh[pousr]_[A-Za-z0-9_.-]{20,}'), REDACTED],
  [token('github_pat_[A-Za-z0-9_]{20,}'), REDACTED],
  // Groq, OpenAI-style, Google, npm, AWS access key IDs, Slack.
  [token('gsk_[A-Za-z0-9]{20,}'), REDACTED],
  [token('sk-[A-Za-z0-9_-]{20,}'), REDACTED],
  [token('AIza[A-Za-z0-9_-]{35}'), REDACTED],
  [token('npm_[A-Za-z0-9]{36}'), REDACTED],
  [token('(?:AKIA|ASIA)[0-9A-Z]{16}(?![0-9A-Za-z])'), REDACTED],
  [token('xox[abeoprs]-[A-Za-z0-9-]{10,}'), REDACTED],
  // JWTs (GitHub App and Actions OIDC tokens).
  [token('eyJ[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}'), REDACTED],
  // Authorization values: after the header name, or a bearer value with a digit in it (prose has none).
  [
    /(authorization["'\\]{0,4}\s?[:=]\s?["'\\]{0,4}(?:basic|bearer|token)\s{1,4})[A-Za-z0-9._~+/=:-]{6,}/gi,
    `$1${REDACTED}`,
  ],
  [
    token('(bearer\\s{1,4})(?=[A-Za-z._~+/=-]{0,200}\\d)[A-Za-z0-9._~+/=-]{16,}', 'gi'),
    `$1${REDACTED}`,
  ],
  // name=value in form bodies, query strings and connection strings.
  [
    /((?:client_secret|password|passwd|pwd|access_token|refresh_token|api_?key|secret)=)[^\s"'\\&,;]{4,}/gi,
    `$1${REDACTED}`,
  ],
  // Passwords in connection URLs. In a database URL the password runs to the last `@`: it may hold `/` or `@` unescaped.
  [
    /((?:postgres(?:ql)?|rediss?|mysql|mongodb(?:\+srv)?|amqps?):\/\/[^\s:/@"\\]{0,200}):[^\s"\\]{1,500}@/gi,
    `$1:${REDACTED}@`,
  ],
  [
    /(?<![A-Za-z0-9+.-])([A-Za-z][A-Za-z0-9+.-]{1,30}:\/\/[^\s:/@"\\]{0,200}):[^\s@"\\/]{1,500}@/g,
    `$1:${REDACTED}@`,
  ],
  // A token as the whole user part: https://<token>@host.
  [/(https?:\/\/)[^\s:/@"\\]{16,500}@/gi, `$1${REDACTED}@`],
];

/** `text` with every secret-shaped value replaced by `[redacted]`. */
export function scrubSecrets(text: string): string {
  let out = text;
  for (const [pattern, replacement] of PATTERNS) out = out.replace(pattern, replacement);
  return out;
}

export const containsSecret = (text: string): boolean => scrubSecrets(text) !== text;
