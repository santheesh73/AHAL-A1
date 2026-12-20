// GitHub Actions endpoints (B11, S05/S06): which tenant and repository an Actions OIDC token's `repository_id` names,
// and what a PR head's analysis produced. The token carries no installation ID, so the repository's tenant is found
// through `public.object_index` (a `repo_…` row, filled on first lookup) and, failing that, by asking each active
// installation's tenant.
import { repoIdOf, type TestSelection } from '@ahal/contracts';

import type { DbClient } from './client.js';
import { applySettingsPatch, SETTINGS_DEFAULTS, type StoredSettings } from './dashboard-store.js';
import { withTenant, type TenantTx } from './tenant.js';

export interface ActionsRepo {
  installationId: string;
  repoId: string;
  githubRepoId: number;
  fullName: string;
  defaultBranch: string;
  /** True when the repository was found by scanning tenants (an index miss), not through `object_index`. */
  scanned?: boolean;
}

async function enabledRepo(
  client: DbClient,
  installationId: string,
  githubRepoId: number,
): Promise<Omit<ActionsRepo, 'installationId'> | null> {
  const { rows } = await withTenant(client, installationId, (tx) =>
    tx.query<{ id: string; github_repo_id: string; full_name: string; default_branch: string }>(
      `SELECT id, github_repo_id, full_name, default_branch FROM repos WHERE github_repo_id = $1 AND disabled_at IS NULL`,
      [githubRepoId],
    ),
  );
  const r = rows[0];
  return r
    ? {
        repoId: r.id,
        githubRepoId: Number(r.github_repo_id),
        fullName: r.full_name,
        defaultBranch: r.default_branch,
      }
    : null;
}

/** Installations that are registered, not uninstalled and not suspended. */
async function servedInstallations(client: DbClient): Promise<string[]> {
  const { rows } = await client.pool.query<{ id: string }>(
    'SELECT id FROM installations WHERE deleted_at IS NULL AND suspended_at IS NULL ORDER BY id',
  );
  return rows.map((r) => r.id);
}

/**
 * The enabled repository with this GitHub repository ID in a served (active, not suspended) installation, or null.
 * A repository moved to another installation is found again by the scan and its index row repointed.
 */
export async function actionsRepo(
  client: DbClient,
  githubRepoId: number,
  options: { scan?: boolean } = {},
): Promise<ActionsRepo | null> {
  // The index key; the stored repo_id is the tenant's own ID for the repository.
  const key = repoIdOf(githubRepoId);
  const served = new Set(await servedInstallations(client));
  const { rows } = await client.pool.query<{ installation_id: string }>(
    'SELECT installation_id FROM object_index WHERE id = $1',
    [key],
  );
  const indexed = rows[0]?.installation_id;
  if (indexed && served.has(indexed)) {
    const repo = await enabledRepo(client, indexed, githubRepoId);
    if (repo) return { installationId: indexed, ...repo };
  }
  // The scan is the expensive path (one transaction per served installation); callers budget it.
  if (options.scan === false) return null;
  for (const installationId of served) {
    if (installationId === indexed) continue;
    const repo = await enabledRepo(client, installationId, githubRepoId);
    if (!repo) continue;
    await client.pool.query(
      `INSERT INTO object_index (id, installation_id, repo_id) VALUES ($1, $2, $3)
       ON CONFLICT (id) DO UPDATE SET installation_id = EXCLUDED.installation_id, repo_id = EXCLUDED.repo_id`,
      [key, installationId, repo.repoId],
    );
    return { installationId, ...repo, scanned: true };
  }
  return null;
}

/** The repository's stored settings with defaults applied (enforceTestSelection lives here). */
export async function actionsSettings(tx: TenantTx, repoId: string): Promise<StoredSettings> {
  const { rows } = await tx.query<{ settings: unknown }>(
    'SELECT settings FROM repos WHERE id = $1',
    [repoId],
  );
  return applySettingsPatch(
    { ...SETTINGS_DEFAULTS, budget: { ...SETTINGS_DEFAULTS.budget } },
    rows[0]?.settings ?? {},
  );
}

export type HeadAnalysis =
  | { state: 'none' }
  | { state: 'queued' | 'running' | 'failed' | 'superseded' }
  | {
      state: 'completed' | 'partial' | 'over_budget';
      predictionId: string | null;
      /** The prediction report's own status and test selection, when a prediction was stored. */
      report: { status: string; tests: TestSelection } | null;
    };

/** What the analysis of this PR head produced (S06). */
export async function headAnalysis(
  tx: TenantTx,
  repoId: string,
  prNumber: number,
  headSha: string,
): Promise<HeadAnalysis> {
  const { rows } = await tx.query<{
    status: string;
    prediction_id: string | null;
    report_status: string | null;
    tests: TestSelection | null;
  }>(
    `SELECT a.status, a.prediction_id, p.report->>'status' AS report_status, p.report->'tests' AS tests
     FROM pull_requests pr JOIN analyses a ON a.pr_id = pr.id
       LEFT JOIN predictions p ON p.id = a.prediction_id
     WHERE pr.repo_id = $1 AND pr.number = $2 AND a.head_sha = $3`,
    [repoId, prNumber, headSha],
  );
  const a = rows[0];
  if (!a) return { state: 'none' };
  if (a.status === 'completed' || a.status === 'partial' || a.status === 'over_budget')
    return {
      state: a.status,
      predictionId: a.prediction_id,
      report:
        a.report_status !== null && a.tests !== null
          ? { status: a.report_status, tests: a.tests }
          : null,
    };
  return { state: a.status as 'queued' | 'running' | 'failed' | 'superseded' };
}
