// E01–E04: GitHub OAuth login through the AHAL GitHub App, logout and the current session (Contract.md §6–§7).
// E01/E02 are full-page navigations: a problem thrown here reaches the user as a redirect to the login page
// (plugins/errors.ts), never as JSON.
import type { FastifyReply, FastifyRequest } from 'fastify';

import { userIdOf, API_PREFIX, type MeResponse } from '@ahal/contracts';
import {
  createSession,
  deleteExpiredSessions,
  reposByGithubIds,
  upsertUser,
  withTenant,
} from '@ahal/db';
import { GitHubApiError, OAuthGrantError } from '@ahal/github';

import { randomCsrfToken, randomToken, safeEqual, sha256Hex } from '../../auth/crypto.js';
import { sealTokens, SESSION_TTL_MS, sessionCookieOptions, type Auth } from '../../auth/session.js';
import { permissionKey, reposByInstallation } from '../../auth/visibility.js';
import { SESSION_COOKIE } from '../../plugins/security.js';
import { githubUnavailable, HttpProblem } from '../../problem.js';
import { authOf } from './access.js';
import type { DashboardDeps, LiveHandlers } from './types.js';
import { cmp } from './util.js';

export const OAUTH_STATE_COOKIE = 'ahal_oauth_state';
const OAUTH_STATE_PATH = `${API_PREFIX}/auth/github`;
const OAUTH_STATE_TTL_S = 600;
const RELATIVE_PATH = /^\/(?![/\\])[^\s]*$/;

const badState = () =>
  new HttpProblem(
    'invalid_oauth_state',
    'The login state is missing or does not match; start the login again.',
  );

const githubDown = (request: FastifyRequest, e: GitHubApiError, now: Date) => {
  request.log.warn({ status: e.status, err: e.message }, 'GitHub OAuth call failed');
  return githubUnavailable(e, now);
};

export function authHandlers(deps: DashboardDeps, auth: Auth): LiveHandlers {
  return {
    E01: (request: FastifyRequest, reply: FastifyReply) => {
      const { returnTo } = request.query as { returnTo: string };
      const state = randomToken();
      reply.setCookie(
        OAUTH_STATE_COOKIE,
        `${state}.${Buffer.from(returnTo).toString('base64url')}`,
        {
          path: OAUTH_STATE_PATH,
          httpOnly: true,
          secure: true,
          sameSite: 'lax',
          signed: true,
          maxAge: OAUTH_STATE_TTL_S,
        },
      );
      return Promise.resolve(reply.redirect(deps.github.authorizeUrl(state), 302));
    },

    E02: async (request, reply) => {
      const q = request.query as { code?: string; state: string; error?: string };
      const raw = request.cookies[OAUTH_STATE_COOKIE];
      reply.clearCookie(OAUTH_STATE_COOKIE, { path: OAUTH_STATE_PATH });
      const unsigned = raw ? request.unsignCookie(raw) : null;
      const [state, encodedReturnTo] =
        unsigned?.valid && unsigned.value ? unsigned.value.split('.') : [];
      if (!state || !encodedReturnTo || !safeEqual(state, q.state)) throw badState();
      const returnTo = Buffer.from(encodedReturnTo, 'base64url').toString('utf8');
      if (!RELATIVE_PATH.test(returnTo)) throw badState();

      if (q.error) {
        if (q.error === 'access_denied')
          return reply.redirect(`${deps.webOrigin}/login?error=access_denied`, 302);
        throw new HttpProblem('bad_request', `GitHub returned an OAuth error: ${q.error}.`);
      }
      const now = deps.now();
      let tokens;
      let ghUser;
      try {
        tokens = await deps.github.exchangeCode(q.code!, now);
        ghUser = await deps.github.user(tokens.accessToken);
      } catch (e) {
        if (e instanceof OAuthGrantError)
          throw new HttpProblem('bad_request', 'GitHub refused the login code; sign in again.');
        if (e instanceof GitHubApiError) throw githubDown(request, e, now);
        throw e;
      }
      const userId = await upsertUser(deps.db, {
        id: userIdOf(ghUser.id),
        githubUserId: ghUser.id,
        login: ghUser.login,
        name: ghUser.name,
        avatarUrl: ghUser.avatarUrl,
      });
      const sessionId = randomToken();
      await createSession(deps.db, {
        idHash: sha256Hex(sessionId),
        userId,
        csrfToken: randomCsrfToken(),
        ...sealTokens(deps.cipher, tokens),
        expiresAt: new Date(now.getTime() + SESSION_TTL_MS),
        now,
      });
      // A fresh login reads fresh permissions. Logins also sweep expired sessions (and their sealed tokens).
      await deps.cache.del(permissionKey(userId)).catch(() => undefined);
      await deleteExpiredSessions(deps.db, now).catch(() => undefined);
      reply.setCookie(SESSION_COOKIE, sessionId, sessionCookieOptions(SESSION_TTL_MS / 1000));
      return reply.redirect(`${deps.webOrigin}${returnTo}`, 302);
    },

    // E03/E04: the session (and E03's CSRF token) were checked in the route's preParsing hook.
    E03: async (request, reply) => {
      await auth.endSession(reply, authOf(request));
      return reply.code(204).send();
    },

    E04: async (request) => {
      const ctx = authOf(request);
      const v = await ctx.visibility();
      const visible = reposByInstallation(v);
      const installations: MeResponse['installations'] = [];
      for (const inst of v.installations) {
        const ids = (visible.get(inst.id) ?? []).map((r) => r.githubRepoId);
        const repoCount = ids.length
          ? (await withTenant(deps.db, inst.id, (tx) => reposByGithubIds(tx, ids))).length
          : 0;
        installations.push({
          id: inst.id,
          accountLogin: inst.accountLogin,
          accountType: inst.accountType,
          repoCount,
        });
      }
      installations.sort((a, b) => cmp(a.accountLogin, b.accountLogin) || cmp(a.id, b.id));
      const body: MeResponse = {
        user: {
          id: ctx.user.id,
          githubLogin: ctx.user.login,
          name: ctx.user.name,
          avatarUrl: ctx.user.avatarUrl,
        },
        installations,
        csrfToken: ctx.session.csrfToken,
      };
      return body;
    },
  };
}
