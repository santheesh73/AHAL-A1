// Dashboard users and sessions (B7, ADR 0017), public schema. The API owns cookie handling and token encryption: this
// module stores only a session ID's hash and already-encrypted GitHub tokens.
import type { DbClient } from './client.js';
import { withTenant } from './tenant.js';

export interface UserRecord {
  id: string;
  githubUserId: number;
  login: string;
  name: string | null;
  avatarUrl: string;
}

/**
 * Creates or refreshes the user from GitHub's `/user` (login, name and avatar can change). Returns the stored user ID:
 * `user.id` for a new user, the existing ID otherwise (an ID never changes).
 */
export async function upsertUser(client: DbClient, user: UserRecord): Promise<string> {
  const { rows } = await client.pool.query<{ id: string }>(
    `INSERT INTO users (id, github_user_id, login, name, avatar_url) VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (github_user_id) DO UPDATE SET login = EXCLUDED.login, name = EXCLUDED.name,
       avatar_url = EXCLUDED.avatar_url
     RETURNING id`,
    [user.id, user.githubUserId, user.login, user.name, user.avatarUrl],
  );
  return rows[0]!.id;
}

/** GitHub tokens as stored: ciphertext only (the API encrypts and decrypts). */
export interface StoredTokens {
  githubToken: string;
  githubTokenExpiresAt: Date | null;
  githubRefreshToken: string | null;
  githubRefreshExpiresAt: Date | null;
}

export interface SessionRow extends StoredTokens {
  idHash: string;
  csrfToken: string;
  expiresAt: Date;
  lastSeenAt: Date;
  user: UserRecord;
}

export async function createSession(
  client: DbClient,
  s: StoredTokens & {
    idHash: string;
    userId: string;
    csrfToken: string;
    expiresAt: Date;
    now: Date;
  },
): Promise<void> {
  await client.pool.query(
    `INSERT INTO sessions (id_hash, user_id, csrf_token, github_token, github_token_expires_at, github_refresh_token,
       github_refresh_expires_at, created_at, last_seen_at, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8, $9)`,
    [
      s.idHash,
      s.userId,
      s.csrfToken,
      s.githubToken,
      s.githubTokenExpiresAt,
      s.githubRefreshToken,
      s.githubRefreshExpiresAt,
      s.now,
      s.expiresAt,
    ],
  );
}

/** The live session for this ID hash, or null (unknown or expired at `now`). */
export async function findSession(
  client: DbClient,
  idHash: string,
  now: Date,
): Promise<SessionRow | null> {
  const { rows } = await client.pool.query<{
    id_hash: string;
    csrf_token: string;
    github_token: string;
    github_token_expires_at: Date | null;
    github_refresh_token: string | null;
    github_refresh_expires_at: Date | null;
    expires_at: Date;
    last_seen_at: Date;
    user_id: string;
    github_user_id: string;
    login: string;
    name: string | null;
    avatar_url: string;
  }>(
    `SELECT s.id_hash, s.csrf_token, s.github_token, s.github_token_expires_at, s.github_refresh_token,
       s.github_refresh_expires_at, s.expires_at, s.last_seen_at,
       u.id AS user_id, u.github_user_id, u.login, u.name, u.avatar_url
     FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.id_hash = $1 AND s.expires_at > $2`,
    [idHash, now],
  );
  const r = rows[0];
  if (!r) return null;
  return {
    idHash: r.id_hash,
    csrfToken: r.csrf_token,
    githubToken: r.github_token,
    githubTokenExpiresAt: r.github_token_expires_at,
    githubRefreshToken: r.github_refresh_token,
    githubRefreshExpiresAt: r.github_refresh_expires_at,
    expiresAt: r.expires_at,
    lastSeenAt: r.last_seen_at,
    user: {
      id: r.user_id,
      githubUserId: Number(r.github_user_id),
      login: r.login,
      name: r.name,
      avatarUrl: r.avatar_url,
    },
  };
}

/** Slides the expiry (the caller throttles how often). */
export async function touchSession(
  client: DbClient,
  idHash: string,
  at: { now: Date; expiresAt: Date },
): Promise<void> {
  await client.pool.query(
    'UPDATE sessions SET last_seen_at = $2, expires_at = $3 WHERE id_hash = $1',
    [idHash, at.now, at.expiresAt],
  );
}

/**
 * Runs `fn` while holding the session row's lock, so a token refresh happens once across API instances (GitHub
 * refresh tokens are single-use). `fn` sees the stored tokens (null: no such session) and may return new ones to store
 * in the same transaction. Keep `fn` short: it holds a database connection while it calls GitHub.
 */
export async function withSessionTokensLocked<T>(
  client: DbClient,
  idHash: string,
  fn: (current: StoredTokens | null) => Promise<{ result: T; store?: StoredTokens }>,
): Promise<T> {
  const tx = await client.pool.connect();
  try {
    await tx.query('BEGIN');
    const { rows } = await tx.query<{
      github_token: string;
      github_token_expires_at: Date | null;
      github_refresh_token: string | null;
      github_refresh_expires_at: Date | null;
    }>(
      `SELECT github_token, github_token_expires_at, github_refresh_token, github_refresh_expires_at
       FROM sessions WHERE id_hash = $1 FOR UPDATE`,
      [idHash],
    );
    const r = rows[0];
    const { result, store } = await fn(
      r
        ? {
            githubToken: r.github_token,
            githubTokenExpiresAt: r.github_token_expires_at,
            githubRefreshToken: r.github_refresh_token,
            githubRefreshExpiresAt: r.github_refresh_expires_at,
          }
        : null,
    );
    if (store)
      await tx.query(
        `UPDATE sessions SET github_token = $2, github_token_expires_at = $3, github_refresh_token = $4,
           github_refresh_expires_at = $5 WHERE id_hash = $1`,
        [
          idHash,
          store.githubToken,
          store.githubTokenExpiresAt,
          store.githubRefreshToken,
          store.githubRefreshExpiresAt,
        ],
      );
    await tx.query('COMMIT');
    return result;
  } catch (error) {
    await tx.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    tx.release();
  }
}

/** After a token refresh. */
export async function setSessionTokens(
  client: DbClient,
  idHash: string,
  tokens: StoredTokens,
): Promise<void> {
  await client.pool.query(
    `UPDATE sessions SET github_token = $2, github_token_expires_at = $3, github_refresh_token = $4,
       github_refresh_expires_at = $5 WHERE id_hash = $1`,
    [
      idHash,
      tokens.githubToken,
      tokens.githubTokenExpiresAt,
      tokens.githubRefreshToken,
      tokens.githubRefreshExpiresAt,
    ],
  );
}

export async function deleteSession(client: DbClient, idHash: string): Promise<void> {
  await client.pool.query('DELETE FROM sessions WHERE id_hash = $1', [idHash]);
}

/** Housekeeping: removes sessions expired before `now`. Returns how many. */
export async function deleteExpiredSessions(client: DbClient, now: Date): Promise<number> {
  const r = await client.pool.query('DELETE FROM sessions WHERE expires_at <= $1', [now]);
  return r.rowCount ?? 0;
}

export interface ActiveInstallation {
  id: string;
  githubInstallationId: number;
  accountLogin: string;
  accountType: 'organization' | 'user' | null;
  suspended: boolean;
}

/** The registered, not uninstalled installations among these GitHub installation IDs. */
export async function activeInstallations(
  client: DbClient,
  githubInstallationIds: readonly number[],
): Promise<ActiveInstallation[]> {
  if (githubInstallationIds.length === 0) return [];
  const { rows } = await client.pool.query<{
    id: string;
    github_installation_id: string;
    account_login: string;
    account_type: string | null;
    suspended: boolean;
  }>(
    `SELECT id, github_installation_id, account_login, account_type, suspended_at IS NOT NULL AS suspended
     FROM installations WHERE github_installation_id = ANY($1::bigint[]) AND deleted_at IS NULL ORDER BY id`,
    [githubInstallationIds],
  );
  return rows.map((r) => ({
    id: r.id,
    githubInstallationId: Number(r.github_installation_id),
    accountLogin: r.account_login,
    accountType:
      r.account_type === 'organization' || r.account_type === 'user' ? r.account_type : null,
    suspended: r.suspended,
  }));
}

/** Where a prediction or dismissal lives (`object_index`), or null. */
export async function locateObject(
  client: DbClient,
  id: string,
): Promise<{ installationId: string; repoId: string } | null> {
  const { rows } = await client.pool.query<{ installation_id: string; repo_id: string }>(
    'SELECT installation_id, repo_id FROM object_index WHERE id = $1',
    [id],
  );
  return rows[0] ? { installationId: rows[0].installation_id, repoId: rows[0].repo_id } : null;
}

export interface InstallationGrant {
  installation: ActiveInstallation;
  /** GitHub repository IDs of the installation's enabled repositories. */
  githubRepoIds: number[];
}

/**
 * Dev only (`SEED_USER_GITHUB_LOGIN`): one registered installation and its enabled repositories, or null when it is not
 * registered (the seed has not run) or is uninstalled.
 */
export async function installationGrant(
  client: DbClient,
  installationId: string,
): Promise<InstallationGrant | null> {
  const { rows } = await client.pool.query<{ github_installation_id: string }>(
    'SELECT github_installation_id FROM installations WHERE id = $1 AND deleted_at IS NULL',
    [installationId],
  );
  if (rows.length === 0) return null;
  const [installation] = await activeInstallations(client, [
    Number(rows[0]!.github_installation_id),
  ]);
  if (installation === undefined) return null;
  const repos = await withTenant(client, installationId, (tx) =>
    tx.query<{ github_repo_id: string }>(
      'SELECT github_repo_id FROM repos WHERE disabled_at IS NULL AND github_repo_id IS NOT NULL ORDER BY id',
    ),
  );
  return { installation, githubRepoIds: repos.rows.map((r) => Number(r.github_repo_id)) };
}
