// GitHub Actions OIDC verification for S05/S06 (B11, ADR 0021). RS256 only, with node:crypto (no JWT library): the
// key comes from the issuer's JWKS (`<issuer>/.well-known/jwks`), cached for an hour and refetched once on an unknown
// `kid` (at most once a minute, so made-up `kid`s cannot drive traffic to the issuer). The token is never logged.
import { createPublicKey, verify, type JsonWebKey, type KeyObject } from 'node:crypto';

/** The claims AHAL reads from a GitHub Actions OIDC token. */
export interface ActionsClaims {
  /** GitHub's numeric repository ID (a string claim). */
  repositoryId: number;
  /** owner/name, for logs. */
  repository: string;
  /** e.g. `refs/heads/main` or `refs/pull/12/merge`. */
  ref: string;
  sha: string;
  eventName: string;
  runId: number | null;
}

export class OidcError extends Error {
  override readonly name = 'OidcError';
}

export interface OidcVerifierOptions {
  issuer: string;
  audience: string;
  /** Epoch ms; injectable for tests. */
  now?: () => number;
  fetch?: typeof fetch;
}

export interface OidcVerifier {
  verify(token: string): Promise<ActionsClaims>;
}

const SKEW_S = 60;
const JWKS_TTL_MS = 3_600_000;
const MIN_REFETCH_MS = 60_000;
const MAX_TOKEN_BYTES = 16 * 1024;

const b64url = (s: string) => Buffer.from(s, 'base64url');

function decodeJson(part: string): Record<string, unknown> {
  try {
    const v: unknown = JSON.parse(b64url(part).toString('utf8'));
    if (v && typeof v === 'object' && !Array.isArray(v)) return v as Record<string, unknown>;
  } catch {
    // fall through
  }
  throw new OidcError('malformed token');
}

const str = (v: unknown, name: string): string => {
  if (typeof v !== 'string' || v === '') throw new OidcError(`missing claim ${name}`);
  return v;
};
const num = (v: unknown, name: string): number => {
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new OidcError(`missing claim ${name}`);
  return v;
};

export function createOidcVerifier(options: OidcVerifierOptions): OidcVerifier {
  const now = options.now ?? Date.now;
  const doFetch = options.fetch ?? fetch;
  const issuer = options.issuer.replace(/\/$/, '');
  let keys = new Map<string, KeyObject>();
  let fetchedAt = -Infinity;
  /** Last fetch attempt, successful or not: an issuer outage costs at most one fetch per MIN_REFETCH_MS. */
  let attemptedAt = -Infinity;
  let inflight: Promise<void> | null = null;

  async function refresh(): Promise<void> {
    inflight ??= (async () => {
      attemptedAt = now();
      try {
        const res = await doFetch(`${issuer}/.well-known/jwks`, {
          signal: AbortSignal.timeout(5_000),
          headers: { accept: 'application/json' },
        });
        if (!res.ok) throw new Error(`JWKS ${res.status}`);
        const body = (await res.json()) as { keys?: (JsonWebKey & { kid?: string })[] };
        const next = new Map<string, KeyObject>();
        for (const jwk of body.keys ?? []) {
          if (jwk.kty !== 'RSA' || typeof jwk.kid !== 'string') continue;
          if (jwk.use !== undefined && jwk.use !== 'sig') continue;
          try {
            next.set(jwk.kid, createPublicKey({ key: jwk, format: 'jwk' }));
          } catch {
            // One malformed key must not reject the issuer's other keys.
          }
        }
        keys = next;
        fetchedAt = now();
      } finally {
        inflight = null;
      }
    })();
    return inflight;
  }

  async function keyFor(kid: string): Promise<KeyObject> {
    const stale = now() - fetchedAt > JWKS_TTL_MS;
    const mayFetch = now() - attemptedAt > MIN_REFETCH_MS;
    if (mayFetch && (stale || !keys.has(kid))) {
      try {
        await refresh();
      } catch {
        // A JWKS outage keeps the cached keys; with none, the token cannot be checked.
        if (keys.size === 0) throw new OidcError('signing keys unavailable');
      }
    }
    if (keys.size === 0) throw new OidcError('signing keys unavailable');
    const key = keys.get(kid);
    if (!key) throw new OidcError('unknown signing key');
    return key;
  }

  return {
    async verify(token) {
      if (token.length > MAX_TOKEN_BYTES) throw new OidcError('token too large');
      const parts = token.split('.');
      if (parts.length !== 3) throw new OidcError('malformed token');
      const [h, p, s] = parts as [string, string, string];
      const header = decodeJson(h);
      if (header.alg !== 'RS256') throw new OidcError('unsupported alg');
      const kid = str(header.kid, 'kid');
      const key = await keyFor(kid);
      if (!verify('RSA-SHA256', Buffer.from(`${h}.${p}`), key, b64url(s)))
        throw new OidcError('bad signature');

      const c = decodeJson(p);
      if (str(c.iss, 'iss').replace(/\/$/, '') !== issuer) throw new OidcError('wrong issuer');
      const aud = c.aud;
      const auds = Array.isArray(aud) ? aud : [aud];
      if (!auds.includes(options.audience)) throw new OidcError('wrong audience');
      const t = now() / 1000;
      if (num(c.exp, 'exp') < t - SKEW_S) throw new OidcError('expired');
      if (c.nbf !== undefined && num(c.nbf, 'nbf') > t + SKEW_S)
        throw new OidcError('not yet valid');
      if (c.iat !== undefined && num(c.iat, 'iat') > t + SKEW_S)
        throw new OidcError('issued in the future');

      const repositoryId = Number(str(c.repository_id, 'repository_id'));
      if (!Number.isSafeInteger(repositoryId) || repositoryId <= 0)
        throw new OidcError('bad repository_id');
      const sha = str(c.sha, 'sha');
      if (!/^[0-9a-f]{40}$/.test(sha)) throw new OidcError('bad sha');
      const runId =
        typeof c.run_id === 'string' && /^\d+$/.test(c.run_id) ? Number(c.run_id) : null;
      return {
        repositoryId,
        repository: str(c.repository, 'repository'),
        ref: str(c.ref, 'ref'),
        sha,
        eventName: str(c.event_name, 'event_name'),
        runId,
      };
    },
  };
}
