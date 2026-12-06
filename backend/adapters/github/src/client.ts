// GitHub App REST client (B6, ADR 0016): App JWT (RS256 via node:crypto), cached installation tokens, and the few
// REST calls AHAL makes — check runs and one PR comment. Uses Node's fetch (no SDK, no new dependency), like issues.ts.
// Tokens and the private key never appear in errors or logs.
import { createPrivateKey, createSign, type KeyObject } from 'node:crypto';

import { GitHubApiError } from './issues.js';

export interface GitHubAppOptions {
  appId: string;
  /** PEM text of the App's private key. */
  privateKey: string;
  /** REST base URL; default https://api.github.com (GitHub Enterprise Server or a local fake otherwise). */
  baseUrl?: string;
  fetch?: typeof fetch;
  /** Epoch milliseconds; injectable for tests. */
  now?: () => number;
}

const b64url = (data: string | Buffer) => Buffer.from(data).toString('base64url');

/** The App's JSON Web Token: valid 9 minutes, issued 60 s in the past to absorb clock drift (GitHub's guidance). */
export function appJwt(appId: string, key: KeyObject | string, nowMs: number): string {
  const iat = Math.floor(nowMs / 1000) - 60;
  const head = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const body = b64url(JSON.stringify({ iat, exp: iat + 600, iss: appId }));
  const signer = createSign('RSA-SHA256');
  signer.update(`${head}.${body}`);
  return `${head}.${body}.${signer.sign(key).toString('base64url')}`;
}

/** Installation tokens are reused until 5 minutes before they expire. */
const TOKEN_MARGIN_MS = 5 * 60_000;

export interface GitHubAppClient {
  installationToken(installationId: number): Promise<string>;
  /** A REST call authenticated as the installation; returns the parsed JSON body (null for 204). */
  request<T>(
    installationId: number,
    method: 'GET' | 'POST' | 'PATCH',
    path: string,
    body?: unknown,
  ): Promise<T>;
  readonly baseUrl: string;
}

export function createGitHubAppClient(options: GitHubAppOptions): GitHubAppClient {
  const baseUrl = (options.baseUrl ?? 'https://api.github.com').replace(/\/$/, '');
  const doFetch = options.fetch ?? fetch;
  const now = options.now ?? Date.now;
  let key: KeyObject;
  try {
    key = createPrivateKey(options.privateKey);
  } catch {
    // Never echo the key material.
    throw new Error('GitHub App private key is not a valid PEM key');
  }
  const tokens = new Map<number, { token: string; expiresAt: number }>();

  async function call<T>(method: string, path: string, auth: string, body: unknown): Promise<T> {
    const res = await doFetch(`${baseUrl}${path}`, {
      method,
      headers: {
        accept: 'application/vnd.github+json',
        'x-github-api-version': '2022-11-28',
        'user-agent': 'ahal-github-app',
        authorization: auth,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!res.ok) {
      const remaining = res.headers.get('x-ratelimit-remaining');
      const reset = res.headers.get('x-ratelimit-reset');
      const retryAfter = res.headers.get('retry-after');
      const limited =
        (res.status === 403 || res.status === 429) && (remaining === '0' || retryAfter !== null);
      throw new GitHubApiError(
        `GitHub ${method} ${path.replace(/\?.*$/, '')} failed with ${res.status}`,
        res.status,
        limited ? Number(reset ?? Math.floor(now() / 1000) + Number(retryAfter ?? 60)) : null,
      );
    }
    return (res.status === 204 ? null : await res.json()) as T;
  }

  async function installationToken(installationId: number): Promise<string> {
    const cached = tokens.get(installationId);
    if (cached && cached.expiresAt - TOKEN_MARGIN_MS > now()) return cached.token;
    const jwt = appJwt(options.appId, key, now());
    const r = await call<{ token: string; expires_at: string }>(
      'POST',
      `/app/installations/${installationId}/access_tokens`,
      `Bearer ${jwt}`,
      undefined,
    );
    tokens.set(installationId, { token: r.token, expiresAt: Date.parse(r.expires_at) });
    return r.token;
  }

  return {
    baseUrl,
    installationToken,
    async request(installationId, method, path, body) {
      const token = await installationToken(installationId);
      return call(method, path, `token ${token}`, body);
    },
  };
}

/** A 5xx, a 429 or a secondary rate limit is worth retrying (BullMQ backoff); anything else is not. */
export const isRetryable = (e: unknown): boolean =>
  e instanceof GitHubApiError && (e.status >= 500 || e.status === 429 || e.rateLimited);
