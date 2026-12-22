// Secret shapes (docs/adr/0022): credentials recognised by their value, wherever they appear. Used by the logger (any
// log line) and by the LLM input guardrail. Every pattern is linear or bounded, and never consumes a quote or a
// backslash other than `\n`/`\r`, so scrubbing a serialized JSON line leaves valid JSON.

export const REDACTED = '[redacted]';

/** PEM body characters, raw or JSON-escaped line breaks included. */
const PEM_BODY = String.raw`(?:[A-Za-z0-9+/=\s:,-]|\\[nr])`;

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
  [/(?<![A-Za-z0-9])gh[pousr]_[A-Za-z0-9_.-]{20,}/g, REDACTED],
  [/(?<![A-Za-z0-9])github_pat_[A-Za-z0-9_]{20,}/g, REDACTED],
  // Groq, AWS access key IDs, Slack.
  [/(?<![A-Za-z0-9])gsk_[A-Za-z0-9]{20,}/g, REDACTED],
  [/(?<![A-Za-z0-9])(?:AKIA|ASIA)[0-9A-Z]{16}(?![0-9A-Za-z])/g, REDACTED],
  [/(?<![A-Za-z0-9])xox[abeoprs]-[A-Za-z0-9-]{10,}/g, REDACTED],
  // JWTs (GitHub App and Actions OIDC tokens).
  [/(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, REDACTED],
  [/\b(Bearer\s{1,4})[A-Za-z0-9._~+/=-]{16,}/gi, `$1${REDACTED}`],
  // Passwords in connection URLs: postgres://user:password@host, redis://:password@host.
  [
    /(?<![A-Za-z0-9+.-])([A-Za-z][A-Za-z0-9+.-]{1,30}:\/\/[^\s:/@"\\]{0,200}):[^\s@"\\/]{1,500}@/g,
    `$1:${REDACTED}@`,
  ],
];

/** `text` with every secret-shaped value replaced by `[redacted]`. */
export function scrubSecrets(text: string): string {
  let out = text;
  for (const [pattern, replacement] of PATTERNS) out = out.replace(pattern, replacement);
  return out;
}

export const containsSecret = (text: string): boolean => scrubSecrets(text) !== text;
