// Dashboard sessions (Contract.md §2, ADR 0017). The `ahal_session` cookie holds a random ID, signed with
// SESSION_SECRET; the database holds its SHA-256, the CSRF token and the user's GitHub tokens (encrypted). Expiry slides
// to 14 days after the last request, written at most once an hour. An expired GitHub user token is refreshed with the
// refresh token; a refused refresh or a revoked token ends the session (401: the web app sends the user to /login).
import type { FastifyReply, FastifyRequest } from 'fastify';

import {
  deleteSession,
  findSession,
  installationGrant,
  withSessionTokensLocked,
  touchSession,
  type DbClient,
  type SessionRow,
  type StoredTokens,
  type UserRecord,
} from '@ahal/db';
import {
  GitHubApiError,
  OAuthGrantError,
  type GitHubUserClient,
  type UserTokens,
} from '@ahal/github';

import { SESSION_COOKIE, webOriginOf } from '../plugins/security.js';
import { HttpProblem } from '../problem.js';
import { safeEqual, sha256Hex, type TokenCipher } from './crypto.js';
import {
  cachedVisibility,
  fetchVisibility,
  permissionKey,
  storeVisibility,
  withSeedGrant,
  type PermissionCache,
  type Visibility,
} from './visibility.js';

export const SESSION_TTL_MS = 14 * 24 * 3600_000;
const SLIDE_EVERY_MS = 3600_000;
/** A user token is refreshed when it has less than a minute left. */
const TOKEN_MARGIN_MS = 60_000;

export const sessionCookieOptions = (maxAgeS: number) =>
  ({
    path: '/',
    httpOnly: true,
    secure: true,
    sameSite: 'lax',
    signed: true,
    maxAge: maxAgeS,
  }) as const;

export interface AuthDeps {
  db: DbClient;
  github: GitHubUserClient;
  cache: PermissionCache;
  cipher: TokenCipher;
  now: () => Date;
  /** The web app's origin: writes from another origin are refused, and OAuth redirects go to `{webOrigin}{returnTo}`. */
  webOrigin: string;
  /**
   * Dev only (`SEED_USER_GITHUB_LOGIN`, refused in production): the user with this GitHub login (case-insensitive)
   * also sees this installation's repositories as admin, without GitHub confirming access.
   */
  seedUser?: { login: string; installationId: string };
}

export interface AuthContext {
  user: UserRecord;
  session: SessionRow;
  /** The user's visibility map (cached 5 minutes; asks GitHub on a miss). */
  visibility(): Promise<Visibility>;
}

const unauthenticated = () => new HttpProblem('unauthenticated', 'Sign in to continue.');

export const sealTokens = (cipher: TokenCipher, t: UserTokens): StoredTokens => ({
  githubToken: cipher.encrypt(t.accessToken),
  githubTokenExpiresAt: t.expiresAt,
  githubRefreshToken: t.refreshToken ? cipher.encrypt(t.refreshToken) : null,
  githubRefreshExpiresAt: t.refreshExpiresAt,
});

export interface Auth {
  /** The request's session, or 401. Slides the expiry. */
  authenticate(request: FastifyRequest, reply: FastifyReply): Promise<AuthContext>;
  /** A write's `Origin`, when sent, must be the web app's, and `X-CSRF-Token` must equal the session's token (constant-time), else 403 csrf_failed. */
  requireCsrf(request: FastifyRequest, ctx: AuthContext): void;
  /** The session cookie's ID hash, if the cookie is present and correctly signed. */
  sessionHash(request: FastifyRequest): string | null;
  /** Ends a session: its row, its user's cached permissions and the cookie. */
  endSession(reply: FastifyReply, ctx: Pick<AuthContext, 'session' | 'user'>): Promise<void>;
}

export function createAuth(deps: AuthDeps): Auth {
  const allowedOrigin = webOriginOf(deps.webOrigin);
  /** One refresh at a time per session in this process (GitHub refresh tokens are single-use). */
  const refreshing = new Map<string, Promise<string>>();

  function sessionHash(request: FastifyRequest): string | null {
    const raw = request.cookies[SESSION_COOKIE];
    if (!raw) return null;
    const unsigned = request.unsignCookie(raw);
    return unsigned.valid && unsigned.value ? sha256Hex(unsigned.value) : null;
  }

  async function endSession(reply: FastifyReply, ctx: Pick<AuthContext, 'session' | 'user'>) {
    await deleteSession(deps.db, ctx.session.idHash);
    await deps.cache.del(permissionKey(ctx.user.id)).catch(() => undefined);
    reply.clearCookie(SESSION_COOKIE, { path: '/' });
  }

  /** A usable access token, from the stored tokens, or null when they need a refresh. */
  const usable = (t: StoredTokens, now: Date): string | null =>
    !t.githubTokenExpiresAt || t.githubTokenExpiresAt.getTime() - TOKEN_MARGIN_MS > now.getTime()
      ? deps.cipher.decrypt(t.githubToken)
      : null;

  /**
   * Refreshes under the session row's lock, so API instances never spend the single-use refresh token twice: an
   * instance that waited on the lock finds the new token already stored and uses it.
   */
  async function refreshToken(session: SessionRow): Promise<string> {
    const now = deps.now();
    return withSessionTokensLocked(deps.db, session.idHash, async (current) => {
      if (!current) throw unauthenticated();
      const fresh = usable(current, now);
      if (fresh) return { result: fresh };
      if (
        !current.githubRefreshToken ||
        (current.githubRefreshExpiresAt && current.githubRefreshExpiresAt <= now)
      )
        throw unauthenticated();
      try {
        const tokens = await deps.github.refresh(
          deps.cipher.decrypt(current.githubRefreshToken),
          now,
        );
        return { result: tokens.accessToken, store: sealTokens(deps.cipher, tokens) };
      } catch (e) {
        if (e instanceof OAuthGrantError) throw unauthenticated();
        throw e;
      }
    });
  }

  async function accessToken(session: SessionRow): Promise<string> {
    const token = usable(session, deps.now());
    if (token) return token;
    let pending = refreshing.get(session.idHash);
    if (!pending) {
      pending = refreshToken(session).finally(() => refreshing.delete(session.idHash));
      refreshing.set(session.idHash, pending);
    }
    return pending;
  }

  return {
    sessionHash,
    endSession,

    async authenticate(request, reply) {
      const idHash = sessionHash(request);
      if (!idHash) throw unauthenticated();
      const now = deps.now();
      const session = await findSession(deps.db, idHash, now);
      if (!session) {
        reply.clearCookie(SESSION_COOKIE, { path: '/' });
        throw unauthenticated();
      }
      if (now.getTime() - session.lastSeenAt.getTime() >= SLIDE_EVERY_MS) {
        const expiresAt = new Date(now.getTime() + SESSION_TTL_MS);
        await touchSession(deps.db, idHash, { now, expiresAt });
        // Re-send the cookie so the browser's expiry slides too.
        const raw = request.unsignCookie(request.cookies[SESSION_COOKIE]!).value!;
        reply.setCookie(SESSION_COOKIE, raw, sessionCookieOptions(SESSION_TTL_MS / 1000));
      }
      const githubVisibility = async (): Promise<Visibility> => {
        const cached = await cachedVisibility(deps.cache, session.user.id);
        if (cached) return cached;
        try {
          const v = await fetchVisibility(deps.db, deps.github, await accessToken(session));
          await storeVisibility(deps.cache, session.user.id, v);
          return v;
        } catch (e) {
          const revoked =
            (e instanceof HttpProblem && e.code === 'unauthenticated') ||
            (e instanceof GitHubApiError && e.status === 401);
          if (revoked) {
            await endSession(reply, ctx);
            throw unauthenticated();
          }
          if (e instanceof GitHubApiError) {
            request.log.warn(
              { status: e.status, err: e.message },
              'GitHub permission lookup failed',
            );
            throw new HttpProblem('unavailable', 'GitHub is unavailable; retry shortly.');
          }
          throw e;
        }
      };
      let visibility: Promise<Visibility> | undefined;
      const ctx: AuthContext = {
        user: session.user,
        session,
        visibility: () =>
          (visibility ??= (async () => {
            const v = await githubVisibility();
            const seed = deps.seedUser;
            if (seed === undefined || seed.login.toLowerCase() !== session.user.login.toLowerCase())
              return v;
            // Applied after the cache (never stored in it), so turning the switch off takes effect at once.
            try {
              const grant = await installationGrant(deps.db, seed.installationId);
              return grant === null ? v : withSeedGrant(v, grant);
            } catch (e) {
              // Dev only: a half-seeded world (installation without its tenant schema) must not break sign-in.
              request.log.warn({ err: (e as Error).message }, 'seed grant lookup failed');
              return v;
            }
          })()),
      };
      return ctx;
    },

    requireCsrf(request, ctx) {
      // Browsers send Origin on every cross-origin write; `null` (sandboxed frames) is foreign too.
      const origin = request.headers.origin;
      if (origin !== undefined && origin !== allowedOrigin)
        throw new HttpProblem('csrf_failed', 'Request from an origin that is not allowed.');
      const header = request.headers['x-csrf-token'];
      const token = Array.isArray(header) ? header[0] : header;
      if (!token || !safeEqual(token, ctx.session.csrfToken))
        throw new HttpProblem('csrf_failed', 'Missing or invalid X-CSRF-Token header.');
    },
  };
}
