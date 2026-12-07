// Authorisation for repo-, PR-, prediction- and dismissal-scoped routes (Contract.md §2): an object is reachable only
// through a repository the user can see (App installed + user can read); anything else is 404, so the API never says
// whether a repository or object exists. Changing settings additionally needs admin or maintain (403).
import type { FastifyRequest } from 'fastify';

import type { Repo } from '@ahal/contracts';
import { locateObject, repoById, withTenant, type RepoRow } from '@ahal/db';

import type { AuthContext } from '../../auth/session.js';
import { HttpProblem } from '../../problem.js';
import type { DashboardDeps } from './types.js';

export const notFound = () =>
  new HttpProblem('not_found', 'The requested resource does not exist.');

/** The request's session (set by the route's onRequest hook). */
export function authOf(request: FastifyRequest): AuthContext {
  if (!request.auth) throw new HttpProblem('unauthenticated', 'Sign in to continue.');
  return request.auth;
}

export interface RepoAccess {
  installationId: string;
  repo: RepoRow;
  canAdmin: boolean;
}

export const toRepo = (a: RepoAccess): Repo => ({
  id: a.repo.id,
  installationId: a.installationId,
  githubRepoId: a.repo.githubRepoId,
  fullName: a.repo.fullName,
  defaultBranch: a.repo.defaultBranch,
  private: a.repo.private,
  tier: a.repo.tier,
  backfill: a.repo.backfill,
  lastActivityAt: a.repo.lastActivityAt,
  permissions: { canAdmin: a.canAdmin },
});

/** The repository if this user may see it in this installation, else null. */
async function accessIn(
  deps: DashboardDeps,
  ctx: AuthContext,
  installationId: string,
  repoId: string,
): Promise<RepoAccess | null> {
  const v = await ctx.visibility();
  const visible = v.repos.filter((r) => r.installationId === installationId);
  if (visible.length === 0) return null;
  const repo = await withTenant(deps.db, installationId, (tx) => repoById(tx, repoId));
  const grant = repo && visible.find((r) => r.githubRepoId === repo.githubRepoId);
  return repo && grant ? { installationId, repo, canAdmin: grant.canAdmin } : null;
}

/** A repository by ID among the user's visible ones (404 otherwise). */
export async function repoForUser(
  deps: DashboardDeps,
  ctx: AuthContext,
  repoId: string,
): Promise<RepoAccess> {
  const v = await ctx.visibility();
  for (const inst of v.installations) {
    const access = await accessIn(deps, ctx, inst.id, repoId);
    if (access) return access;
  }
  throw notFound();
}

/** A prediction or dismissal by ID (via the object index), if its repository is visible to the user (404 otherwise). */
export async function objectForUser(
  deps: DashboardDeps,
  ctx: AuthContext,
  id: string,
): Promise<RepoAccess> {
  // Permissions first: an ID in another tenant must cost the same (GitHub lookups included) as an unknown one.
  await ctx.visibility();
  const where = await locateObject(deps.db, id);
  if (!where) throw notFound();
  const access = await accessIn(deps, ctx, where.installationId, where.repoId);
  if (!access) throw notFound();
  return access;
}
