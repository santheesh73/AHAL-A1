// The fake GitHub's view of the mock world: the mock user and their permission on each repository
// (MOCK_WORLD.repos[].access), plus an outsider who can see nothing of it.
import { MOCK_WORLD } from '@ahal/db/mock-world';

import type { FakeGitHubOAuth } from './fake-github-oauth.js';

export const MOCK_LOGIN = MOCK_WORLD.user.login;
export const OUTSIDER = 'outsider';

type Access = 'read' | 'maintain' | 'admin' | null;

/** Configures the fake for the mock world; `access` overrides the mock user's permission per repo ID. */
export function useMockWorld(github: FakeGitHubOAuth, access: Record<string, Access> = {}): void {
  github.users.set(MOCK_LOGIN, {
    id: MOCK_WORLD.user.githubUserId,
    login: MOCK_LOGIN,
    name: MOCK_WORLD.user.name,
    avatarUrl: MOCK_WORLD.user.avatarUrl,
  });
  github.users.set(OUTSIDER, {
    id: 9_999_999,
    login: OUTSIDER,
    name: null,
    avatarUrl: 'https://avatars.githubusercontent.com/u/9999999',
  });
  github.loginAs = MOCK_LOGIN;
  github.installations.length = 0;
  github.installations.push({
    id: MOCK_WORLD.installation.githubInstallationId,
    accountLogin: MOCK_WORLD.installation.accountLogin,
    accountType: 'Organization',
    repos: MOCK_WORLD.repos.map((r) => {
      const level: Access = r.id in access ? (access[r.id] ?? null) : r.access;
      const grants: Record<string, Exclude<Access, null>> = {};
      if (level) grants[MOCK_LOGIN] = level;
      return { id: r.githubRepoId, fullName: r.fullName, access: grants };
    }),
  });
}
