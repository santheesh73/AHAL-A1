// B3's RepoCheckout backed by the GitHub App mirrors (B6): history mining reads the bare mirror's default branch. As a
// side effect each checkout records the repository's default branch and first-parent commit count (repos table).
import { installationIdFor, setRepoBackfill, withTenant, type DbClient } from '@ahal/db';

import type { RepoCheckout } from '../jobs/history.js';
import type { Mirrors } from './mirror.js';

export function mirrorCheckout(db: DbClient, mirrors: Mirrors): RepoCheckout {
  return {
    async checkout({ installationId, repoId }) {
      const tenant = await installationIdFor(db, installationId);
      if (!tenant) throw new Error(`unknown installation ${installationId}`);
      const fullName = await withTenant(db, tenant, async (tx) => {
        const { rows } = await tx.query<{ full_name: string }>(
          'SELECT full_name FROM repos WHERE id = $1 AND disabled_at IS NULL',
          [repoId],
        );
        return rows[0]?.full_name ?? null;
      });
      if (!fullName) throw new Error(`repository ${repoId} is not registered or is disabled`);
      const path = await mirrors.sync({ repoId, installationId, fullName });
      const branch = await mirrors.defaultBranch(path);
      const commitCount = await mirrors.commitCount(path);
      await withTenant(db, tenant, (tx) =>
        setRepoBackfill(tx, repoId, { defaultBranch: branch.name, commitCount }),
      );
      // The mirror is shared and long-lived: nothing to release.
      return { path, head: branch.head, release: () => Promise.resolve() };
    },
  };
}
