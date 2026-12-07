// Dashboard sessions (Contract.md §2, ADR 0017). The `ahal_session` cookie holds a random ID, signed with
// SESSION_SECRET; the database holds its SHA-256, the CSRF token and the user's GitHub tokens (encrypted). Expiry slides
// to 14 days after the last request, written at most once an hour. An expired GitHub user token is refreshed with the
// refresh token; a refused refresh or a revoked token ends the session (401: the web app sends the user to /login).
import type { FastifyReply, FastifyRequest } from 'fastify';

import {
  deleteSession,
  findSession,
  setSessionTokens,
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

import { SESSION_COOKIE } from '../plugins/security.js';
import { HttpProblem } from '../problem.js';
import { safeEqual, sha256Hex, type TokenCipher } from './crypto.js';
import {
  cachedVisibility,
  fetchVisibility,
  permissionKey,
  storeVisibility,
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
  /** `X-CSRF-Token` must equal the session's token (constant-time), else 403 csrf_failed. */
  requireCsrf(request: FastifyRequest, ctx: AuthContext): void;
  /** The session cookie's ID hash, if the cookie is present and correctly signed. */
  sessionHash(request: FastifyRequest): string | null;
  /** Ends a session: its row, its user's cached permissions and the cookie. */
  endSession(reply: FastifyReply, ctx: Pick<AuthContext, 'session' | 'user'>): Promise<void>;
}

export function createAuth(deps: AuthDeps): Auth {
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

  async function refreshToken(session: SessionRow): Promise<string> {
    const now = deps.now();
    if (
      !session.githubRefreshToken ||
      (session.githubRefreshExpiresAt && session.githubRefreshExpiresAt <= now)
    )
      throw unauthenticated();
    try {
      const tokens = await deps.github.refresh(
        deps.cipher.decrypt(session.githubRefreshToken),
        now,
      );
      await setSessionTokens(deps.db, session.idHash, sealTokens(deps.cipher, tokens));
      return tokens.accessToken;
    } catch (e) {
      if (!(e instanceof OAuthGrantError)) throw e;
      // Another API instance may have refreshed first (the old refresh token is then spent): use its token.
      const latest = await findSession(deps.db, session.idHash, now);
      if (
        latest &&
        latest.githubToken !== session.githubToken &&
        (!latest.githubTokenExpiresAt ||
          latest.githubTokenExpiresAt.getTime() - TOKEN_MARGIN_MS > now.getTime())
      )
        return deps.cipher.decrypt(latest.githubToken);
      throw unauthenticated();
    }
  }

  async function accessToken(session: SessionRow): Promise<string> {
    const expires = session.githubTokenExpiresAt;
    if (!expires || expires.getTime() - TOKEN_MARGIN_MS > deps.now().getTime())
      return deps.cipher.decrypt(session.githubToken);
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
      let visibility: Promise<Visibility> | undefined;
      const ctx: AuthContext = {
        user: session.user,
        session,
        visibility: () =>
          (visibility ??= (async () => {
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
          })()),
      };
      return ctx;
    },

    requireCsrf(request, ctx) {
      const header = request.headers['x-csrf-token'];
      const token = Array.isArray(header) ? header[0] : header;
      if (!token || !safeEqual(token, ctx.session.csrfToken))
        throw new HttpProblem('csrf_failed', 'Missing or invalid X-CSRF-Token header.');
    },
  };
}
