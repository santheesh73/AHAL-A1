// What a dashboard user may see (Contract.md §2, ADR 0017): a repository is visible only when the AHAL App is installed
// on it (a registered installation, an enabled repo row) and the user can read it on GitHub. GitHub's user-to-server
// listings answer both at once: GET /user/installations is the App's installations the user can access, and
// GET /user/installations/{id}/repositories the repositories of one the user can access, with the user's permissions.
// The answer is cached per user for 5 minutes, so a permission change on GitHub shows within 5 minutes.
import { z } from 'zod';

import { activeInstallations, type DbClient, type InstallationGrant } from '@ahal/db';
import type { GitHubUserClient } from '@ahal/github';

export const PERMISSION_TTL_S = 300;
export const permissionKey = (userId: string) => `ahal:perm:${userId}`;

/** A small key-value cache with expiry (Redis in the server; a Map in unit tests). */
export interface PermissionCache {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, ttlSeconds: number): Promise<void>;
  del(key: string): Promise<void>;
}

const VisibilitySchema = z.object({
  installations: z.array(
    z.object({
      id: z.string(),
      githubInstallationId: z.number(),
      accountLogin: z.string(),
      accountType: z.enum(['organization', 'user']),
    }),
  ),
  repos: z.array(
    z.object({ githubRepoId: z.number(), installationId: z.string(), canAdmin: z.boolean() }),
  ),
});
export type Visibility = z.infer<typeof VisibilitySchema>;
export type VisibleRepo = Visibility['repos'][number];

/** Builds the user's visibility from GitHub (with their token) and the registered installations. */
export async function fetchVisibility(
  db: DbClient,
  github: GitHubUserClient,
  token: string,
): Promise<Visibility> {
  const fromGithub = await github.installations(token);
  const active = await activeInstallations(
    db,
    fromGithub.map((i) => i.id),
  );
  const byGithubId = new Map(fromGithub.map((i) => [i.id, i]));
  const installations: Visibility['installations'] = [];
  const repos: VisibleRepo[] = [];
  for (const inst of active) {
    const gh = byGithubId.get(inst.githubInstallationId);
    installations.push({
      id: inst.id,
      githubInstallationId: inst.githubInstallationId,
      accountLogin: gh?.accountLogin ?? inst.accountLogin,
      accountType: gh?.accountType ?? inst.accountType ?? 'organization',
    });
    for (const r of await github.installationRepos(token, inst.githubInstallationId))
      repos.push({ githubRepoId: r.githubRepoId, installationId: inst.id, canAdmin: r.canAdmin });
  }
  return { installations, repos };
}

/**
 * Dev only (`SEED_USER_GITHUB_LOGIN`): adds one installation and its repositories to a visibility map, as admin.
 * Entries GitHub already reported are replaced, so the grant is the same whatever GitHub says.
 */
export function withSeedGrant(v: Visibility, grant: InstallationGrant): Visibility {
  const inst = grant.installation;
  return {
    installations: [
      ...v.installations.filter((i) => i.id !== inst.id),
      {
        id: inst.id,
        githubInstallationId: inst.githubInstallationId,
        accountLogin: inst.accountLogin,
        accountType: inst.accountType ?? 'organization',
      },
    ],
    repos: [
      ...v.repos.filter((r) => r.installationId !== inst.id),
      ...grant.githubRepoIds.map((githubRepoId) => ({
        githubRepoId,
        installationId: inst.id,
        canAdmin: true,
      })),
    ],
  };
}

/** The cached visibility, or null (absent, expired, unreadable or the cache is down). */
export async function cachedVisibility(
  cache: PermissionCache,
  userId: string,
): Promise<Visibility | null> {
  try {
    const raw = await cache.get(permissionKey(userId));
    if (!raw) return null;
    const parsed = VisibilitySchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export async function storeVisibility(
  cache: PermissionCache,
  userId: string,
  v: Visibility,
): Promise<void> {
  try {
    await cache.set(permissionKey(userId), JSON.stringify(v), PERMISSION_TTL_S);
  } catch {
    // The cache is an optimisation: without it every request asks GitHub.
  }
}

/** The visible repositories of each installation (by AHAL installation ID). */
export function reposByInstallation(v: Visibility): Map<string, VisibleRepo[]> {
  const out = new Map<string, VisibleRepo[]>();
  for (const r of v.repos) {
    const list = out.get(r.installationId) ?? [];
    list.push(r);
    out.set(r.installationId, list);
  }
  return out;
}

/** Minimal Redis surface used for the cache (ioredis satisfies it). */
export interface RedisLike {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, mode: 'EX', seconds: number): Promise<unknown>;
  del(key: string): Promise<unknown>;
}

export const redisPermissionCache = (redis: RedisLike): PermissionCache => ({
  get: (key) => redis.get(key),
  set: async (key, value, ttl) => {
    await redis.set(key, value, 'EX', ttl);
  },
  del: async (key) => {
    await redis.del(key);
  },
});

export function memoryPermissionCache(now: () => number = Date.now): PermissionCache {
  const map = new Map<string, { value: string; until: number }>();
  return {
    get: (key) => {
      const e = map.get(key);
      return Promise.resolve(e && e.until > now() ? e.value : null);
    },
    set: (key, value, ttl) => {
      map.set(key, { value, until: now() + ttl * 1000 });
      return Promise.resolve();
    },
    del: (key) => {
      map.delete(key);
      return Promise.resolve();
    },
  };
}
