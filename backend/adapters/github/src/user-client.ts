// GitHub user-to-server client (B7, ADR 0017): the dashboard's OAuth login through the GitHub App, and the two
// listings that say which App-installed repositories a user can see. Node's fetch, no SDK. Tokens, the client secret
// and the OAuth code never appear in errors or logs.
import { GitHubApiError } from './issues.js';

export interface GitHubUserClientOptions {
  clientId: string;
  clientSecret: string;
  /** Web base URL for OAuth (`/login/oauth/*`); default https://github.com. */
  oauthUrl?: string;
  /** REST base URL; default https://api.github.com. */
  apiUrl?: string;
  fetch?: typeof fetch;
  /** Milliseconds, as Date.now. */
  now?: () => number;
}

/** A user access token as GitHub returns it, with expiries as absolute times (null: the token does not expire). */
export interface UserTokens {
  accessToken: string;
  expiresAt: Date | null;
  refreshToken: string | null;
  refreshExpiresAt: Date | null;
}

export interface GitHubUser {
  id: number;
  login: string;
  name: string | null;
  avatarUrl: string;
}

export interface UserInstallation {
  id: number;
  accountLogin: string;
  accountType: 'organization' | 'user';
}

export interface UserRepoAccess {
  githubRepoId: number;
  fullName: string;
  /** `admin` or `maintain` on the repository: may change AHAL settings (E16). */
  canAdmin: boolean;
}

/** The OAuth code or refresh token was refused (expired, revoked or already used): the user must log in again. */
export class OAuthGrantError extends Error {
  override readonly name = 'OAuthGrantError';
  constructor(readonly code: string) {
    super(`GitHub refused the OAuth grant (${code})`);
  }
}

export interface GitHubUserClient {
  /** The consent page URL for this `state`. */
  authorizeUrl(state: string): string;
  /** Exchanges the callback's `code`. */
  exchangeCode(code: string, now: Date): Promise<UserTokens>;
  refresh(refreshToken: string, now: Date): Promise<UserTokens>;
  user(token: string): Promise<GitHubUser>;
  /** Installations of this App that the user can access. */
  installations(token: string): Promise<UserInstallation[]>;
  /** Repositories of one installation that the user can access, with the user's permission. */
  installationRepos(token: string, installationId: number): Promise<UserRepoAccess[]>;
}

const PER_PAGE = 100;
/** A user in thousands of installations is not a dashboard user; stop paginating rather than loop. */
const MAX_PAGES = 50;

const nextLink = (link: string | null): string | null =>
  link
    ?.split(',')
    .find((p) => /rel="next"/.test(p))
    ?.match(/<([^>]+)>/)?.[1] ?? null;

const after = (now: Date, seconds: unknown): Date | null =>
  typeof seconds === 'number' && seconds > 0 ? new Date(now.getTime() + seconds * 1000) : null;

export function createGitHubUserClient(options: GitHubUserClientOptions): GitHubUserClient {
  const oauthUrl = (options.oauthUrl ?? 'https://github.com').replace(/\/$/, '');
  const apiUrl = (options.apiUrl ?? 'https://api.github.com').replace(/\/$/, '');
  const now = options.now ?? Date.now;
  /** No answer at all (DNS, refused connection, reset) is a GitHub outage too: status 0. */
  const doFetch = async (url: string, init: RequestInit): Promise<Response> => {
    try {
      return await (options.fetch ?? fetch)(url, init);
    } catch (e) {
      const cause = (e as { cause?: { code?: unknown } }).cause?.code;
      throw new GitHubApiError(
        `GitHub did not answer (${typeof cause === 'string' ? cause : 'network error'})`,
        0,
        null,
      );
    }
  };
  /** Unix seconds when GitHub's rate limit ends: `Retry-After` (secondary limits) first, as GitHub documents. */
  const rateLimitReset = (res: Response): number | null => {
    if (res.status !== 403 && res.status !== 429) return null;
    const seconds = (name: string) => {
      const value = res.headers.get(name);
      return value !== null && /^\d+$/.test(value) ? Number(value) : null;
    };
    const retryAfter = seconds('retry-after');
    if (retryAfter !== null) return Math.floor(now() / 1000) + retryAfter;
    return seconds('x-ratelimit-remaining') === 0 ? seconds('x-ratelimit-reset') : null;
  };

  async function token(body: Record<string, string>, now: Date): Promise<UserTokens> {
    const res = await doFetch(`${oauthUrl}/login/oauth/access_token`, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        client_id: options.clientId,
        client_secret: options.clientSecret,
        ...body,
      }),
    });
    if (!res.ok)
      throw new GitHubApiError(
        `OAuth token request failed: ${res.status}`,
        res.status,
        rateLimitReset(res),
      );
    // GitHub answers 200 with an `error` field for a bad code or refresh token.
    const json = (await res.json()) as Record<string, unknown>;
    if (typeof json.error === 'string') throw new OAuthGrantError(json.error);
    if (typeof json.access_token !== 'string' || !json.access_token)
      throw new GitHubApiError('OAuth token response has no access token', res.status, null);
    return {
      accessToken: json.access_token,
      expiresAt: after(now, json.expires_in),
      refreshToken:
        typeof json.refresh_token === 'string' && json.refresh_token ? json.refresh_token : null,
      refreshExpiresAt: after(now, json.refresh_token_expires_in),
    };
  }

  async function get(
    accessToken: string,
    url: string,
  ): Promise<{ body: unknown; next: string | null }> {
    // Pagination links come from GitHub's Link header; the token is only ever sent to the configured API origin.
    const target = url.startsWith('http') ? url : `${apiUrl}${url}`;
    if (new URL(target).origin !== new URL(apiUrl).origin)
      throw new GitHubApiError(`GitHub pagination link left ${new URL(apiUrl).origin}`, 0, null);
    const res = await doFetch(target, {
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${accessToken}`,
        'X-GitHub-Api-Version': '2022-11-28',
      },
    });
    if (!res.ok) {
      const path = new URL(url, apiUrl).pathname;
      throw new GitHubApiError(
        `GitHub GET ${path} failed: ${res.status}`,
        res.status,
        rateLimitReset(res),
      );
    }
    return { body: await res.json(), next: nextLink(res.headers.get('link')) };
  }

  async function* pages<T>(accessToken: string, path: string, key: string): AsyncGenerator<T> {
    let url: string | null = `${path}${path.includes('?') ? '&' : '?'}per_page=${PER_PAGE}`;
    for (let i = 0; url && i < MAX_PAGES; i++) {
      const { body, next } = await get(accessToken, url);
      const items = (body as Record<string, unknown>)[key];
      if (!Array.isArray(items)) throw new GitHubApiError(`GitHub ${path}: no ${key}`, 200, null);
      for (const item of items) yield item as T;
      url = next;
    }
  }

  return {
    authorizeUrl(state) {
      const q = new URLSearchParams({ client_id: options.clientId, state });
      return `${oauthUrl}/login/oauth/authorize?${q.toString()}`;
    },
    exchangeCode: (code, now) => token({ code }, now),
    refresh: (refreshToken, now) =>
      token({ grant_type: 'refresh_token', refresh_token: refreshToken }, now),

    async user(accessToken) {
      const { body } = await get(accessToken, '/user');
      const u = body as { id?: unknown; login?: unknown; name?: unknown; avatar_url?: unknown };
      if (typeof u.id !== 'number' || typeof u.login !== 'string' || !u.login)
        throw new GitHubApiError('GitHub /user: unexpected response', 200, null);
      return {
        id: u.id,
        login: u.login,
        name: typeof u.name === 'string' && u.name ? u.name : null,
        avatarUrl:
          typeof u.avatar_url === 'string' && u.avatar_url.startsWith('https://')
            ? u.avatar_url
            : `https://avatars.githubusercontent.com/u/${u.id}`,
      };
    },

    async installations(accessToken) {
      const out: UserInstallation[] = [];
      for await (const i of pages<{ id: number; account?: { login?: string; type?: string } }>(
        accessToken,
        '/user/installations',
        'installations',
      )) {
        if (typeof i.id !== 'number' || !i.account?.login) continue;
        out.push({
          id: i.id,
          accountLogin: i.account.login,
          accountType: i.account.type === 'Organization' ? 'organization' : 'user',
        });
      }
      return out;
    },

    async installationRepos(accessToken, installationId) {
      const out: UserRepoAccess[] = [];
      for await (const r of pages<{
        id: number;
        full_name: string;
        permissions?: { admin?: boolean; maintain?: boolean };
      }>(accessToken, `/user/installations/${installationId}/repositories`, 'repositories')) {
        if (typeof r.id !== 'number' || typeof r.full_name !== 'string') continue;
        out.push({
          githubRepoId: r.id,
          fullName: r.full_name,
          canAdmin: r.permissions?.admin === true || r.permissions?.maintain === true,
        });
      }
      return out;
    },
  };
}
