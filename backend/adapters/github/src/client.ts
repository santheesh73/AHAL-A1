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

export type PermissionLevel = 'read' | 'write';

/**
 * The App's repository permissions (docs/github-app.md §1): least privilege for what AHAL does. Check runs are written;
 * the one PR comment needs `pull_requests: write` (PR comments are issue comments, which GitHub allows with either
 * `issues: write` or `pull_requests: write`). Everything else is read-only. The local fake GitHub enforces these.
 */
export const APP_PERMISSIONS = {
  checks: 'write',
  pull_requests: 'write',
  contents: 'read',
  metadata: 'read',
  issues: 'read',
  actions: 'read',
} as const satisfies Record<string, PermissionLevel>;

/** Narrows an installation token to some repositories (by name) and permissions (GitHub's access_tokens body). */
export interface TokenScope {
  repositories?: readonly string[];
  permissions?: Readonly<Record<string, PermissionLevel>>;
}

export interface GitHubAppClient {
  /** The App's ID (to recognise the App's own comments). */
  readonly appId: string;
  /** An installation token, optionally narrowed (`scope`); each scope is cached separately. */
  installationToken(installationId: number, scope?: TokenScope): Promise<string>;
  /** A REST call authenticated as the App itself (JWT), e.g. webhook deliveries. */
  appRequest<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T>;
  /** A GET as the App returning one page and the next page's path (Link header), or null. */
  appPage<T>(path: string): Promise<{ body: T; next: string | null }>;
  /** A REST call authenticated as the installation; returns the parsed JSON body (null for 204). */
  request<T>(
    installationId: number,
    method: 'GET' | 'POST' | 'PATCH',
    path: string,
    body?: unknown,
  ): Promise<T>;
  /**
   * Downloads a binary as the installation (B8: Actions artifact zips). GitHub answers with a redirect to storage;
   * the token is sent only to the API's origin, never to the redirect target. Stops at `maxBytes` (`too_large`) and
   * `timeoutMs` (throws); 404 and 410 (expired) are `gone`.
   */
  download(installationId: number, path: string, limits: DownloadLimits): Promise<DownloadResult>;
  readonly baseUrl: string;
}

export interface DownloadLimits {
  maxBytes: number;
  timeoutMs: number;
}

export type DownloadResult =
  { status: 'ok'; bytes: Buffer } | { status: 'gone' } | { status: 'too_large' };

/** Redirects followed by `download` (GitHub → storage is one). */
const MAX_REDIRECTS = 3;

const isLoopback = (u: URL) =>
  u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '[::1]';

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
  const tokens = new Map<string, { token: string; expiresAt: number }>();

  function apiError(method: string, path: string, res: Response): GitHubApiError {
    const remaining = res.headers.get('x-ratelimit-remaining');
    const reset = res.headers.get('x-ratelimit-reset');
    const retryAfter = res.headers.get('retry-after');
    const limited =
      (res.status === 403 || res.status === 429) && (remaining === '0' || retryAfter !== null);
    return new GitHubApiError(
      `GitHub ${method} ${path.replace(/\?.*$/, '')} failed with ${res.status}`,
      res.status,
      limited ? Number(reset ?? Math.floor(now() / 1000) + Number(retryAfter ?? 60)) : null,
    );
  }

  async function download(
    installationId: number,
    path: string,
    limits: DownloadLimits,
  ): Promise<DownloadResult> {
    const token = await installationToken(installationId);
    const api = new URL(baseUrl);
    const signal = AbortSignal.timeout(limits.timeoutMs);
    let url = new URL(`${baseUrl}${path}`);
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const toApi = url.origin === api.origin;
      const res = await doFetch(url, {
        redirect: 'manual',
        signal,
        headers: {
          'user-agent': 'ahal-github-app',
          // Storage URLs are pre-signed: the installation token never leaves GitHub's API origin.
          ...(toApi
            ? {
                accept: 'application/vnd.github+json',
                'x-github-api-version': '2022-11-28',
                authorization: `token ${token}`,
              }
            : {}),
        },
      });
      if (res.status >= 300 && res.status < 400) {
        await res.body?.cancel();
        const location = res.headers.get('location');
        if (!location)
          throw new GitHubApiError(`GitHub download redirect without a location`, res.status, null);
        const next = new URL(location, url);
        // https only (a local fake GitHub on loopback may use http).
        if (next.protocol !== 'https:' && !(isLoopback(next) && isLoopback(api)))
          throw new GitHubApiError(
            'GitHub download redirected to a non-https URL',
            res.status,
            null,
          );
        url = next;
        continue;
      }
      if (res.status === 404 || res.status === 410) {
        await res.body?.cancel();
        return { status: 'gone' };
      }
      if (!res.ok) {
        await res.body?.cancel();
        throw apiError('GET', toApi ? path : '(artifact storage)', res);
      }
      const declared = Number(res.headers.get('content-length'));
      if (Number.isFinite(declared) && declared > limits.maxBytes) {
        await res.body?.cancel();
        return { status: 'too_large' };
      }
      const chunks: Buffer[] = [];
      let total = 0;
      if (res.body)
        for await (const chunk of res.body as AsyncIterable<Uint8Array>) {
          total += chunk.byteLength;
          if (total > limits.maxBytes) {
            await res.body.cancel().catch(() => undefined);
            return { status: 'too_large' };
          }
          chunks.push(Buffer.from(chunk));
        }
      return { status: 'ok', bytes: Buffer.concat(chunks) };
    }
    throw new GitHubApiError('GitHub download redirected too many times', 310, null);
  }

  async function call<T>(method: string, path: string, auth: string, body: unknown): Promise<T> {
    return (await callPage<T>(method, path, auth, body)).body;
  }

  /** The body and the `rel="next"` link (cursor pagination), relative to the base URL. */
  async function callPage<T>(
    method: string,
    path: string,
    auth: string,
    body: unknown,
  ): Promise<{ body: T; next: string | null }> {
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
    if (!res.ok) throw apiError(method, path, res);
    const next = /<([^>]+)>;\s*rel="next"/.exec(res.headers.get('link') ?? '')?.[1] ?? null;
    return {
      body: (res.status === 204 ? null : await res.json()) as T,
      next: next?.startsWith(baseUrl) ? next.slice(baseUrl.length) : null,
    };
  }

  async function installationToken(installationId: number, scope?: TokenScope): Promise<string> {
    const body =
      scope && (scope.repositories || scope.permissions)
        ? {
            ...(scope.repositories ? { repositories: [...scope.repositories] } : {}),
            ...(scope.permissions ? { permissions: { ...scope.permissions } } : {}),
          }
        : undefined;
    const cacheKey = `${installationId}\0${body ? JSON.stringify(body) : ''}`;
    const cached = tokens.get(cacheKey);
    if (cached && cached.expiresAt - TOKEN_MARGIN_MS > now()) return cached.token;
    const jwt = appJwt(options.appId, key, now());
    const r = await call<{ token: string; expires_at: string }>(
      'POST',
      `/app/installations/${installationId}/access_tokens`,
      `Bearer ${jwt}`,
      body,
    );
    tokens.set(cacheKey, { token: r.token, expiresAt: Date.parse(r.expires_at) });
    return r.token;
  }

  return {
    baseUrl,
    appId: options.appId,
    installationToken,
    appRequest: (method, path, body) =>
      call(method, path, `Bearer ${appJwt(options.appId, key, now())}`, body),
    appPage: (path) =>
      callPage('GET', path, `Bearer ${appJwt(options.appId, key, now())}`, undefined),
    download,
    async request(installationId, method, path, body) {
      const token = await installationToken(installationId);
      return call(method, path, `token ${token}`, body);
    },
  };
}

/** A 5xx, a 429 or a secondary rate limit is worth retrying (BullMQ backoff); anything else is not. */
export const isRetryable = (e: unknown): boolean =>
  e instanceof GitHubApiError && (e.status >= 500 || e.status === 429 || e.rateLimited);
