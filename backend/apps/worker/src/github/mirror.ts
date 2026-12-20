// Repository mirrors for the GitHub App (B6, ADR 0016): one bare clone per repository under
// `<workdir>/repos/<repoId>.git`, fetched with a short-lived installation token. The token goes to git only through
// `GIT_CONFIG_*` environment variables of the one fetch (an `http.extraHeader`): never in a URL, the repository config,
// a log line or an error. The stored remote is the token-free HTTPS URL. Analyses read from the bare mirror through
// temporary worktrees (analyzeRepo); nothing in the mirror is ever executed.
import { mkdir, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';

import { git } from '@ahal/indexer';

/** Long enough for a first full clone of a large repository. */
const CLONE_TIMEOUT_MS = 30 * 60_000;
const FETCH_TIMEOUT_MS = 10 * 60_000;
const SHA = /^[0-9a-f]{40}$/;

export interface MirrorRepo {
  repoId: string;
  installationId: number;
  /** `owner/name`. */
  fullName: string;
}

export interface MirrorOptions {
  /** Root for mirrors (`AHAL_WORKDIR`). */
  workdir: string;
  /** Clone URL of a repository (token-free). Default: `https://github.com/<owner>/<name>.git`. */
  remoteUrl?: (fullName: string) => string;
  /** A token for fetching this repository (narrowed to it, contents: read); omitted for local remotes (tests). */
  token?: (repo: MirrorRepo) => Promise<string>;
}

export interface Mirrors {
  /**
   * Clones or fetches the default branch, and with `pr` the PR head (`refs/pull/<n>/head`) and `need` commits.
   * Returns the mirror path. Calls for one repository are serialized in this process.
   */
  sync(repo: MirrorRepo, refs?: { pr?: number; need?: readonly string[] }): Promise<string>;
  /** The default branch's name and head in a synced mirror. */
  defaultBranch(path: string): Promise<{ name: string; head: string }>;
  mergeBase(path: string, a: string, b: string): Promise<string>;
  /** Committer time (epoch seconds) of a commit. */
  commitTime(path: string, sha: string): Promise<number>;
  /** `sha` and its ancestors, nearest first (`git rev-list` order), at most `limit`; [] when `sha` is unknown. */
  ancestors(path: string, sha: string, limit: number): Promise<string[]>;
  /** First-parent commits on the default branch. */
  commitCount(path: string): Promise<number>;
  /** Deletes a repository's mirror (repository removed from the App, or the App uninstalled). */
  remove(repoId: string): Promise<void>;
}

/** `https://github.com/…` for github.com; the Enterprise Server host for an `…/api/v3` REST URL. */
export function gitRemoteFor(apiUrl: string): (fullName: string) => string {
  const u = new URL(apiUrl);
  const host = u.hostname === 'api.github.com' ? 'github.com' : u.host;
  return (fullName) => `https://${host}/${fullName}.git`;
}

const authEnv = (token: string): Record<string, string> => ({
  GIT_CONFIG_COUNT: '1',
  GIT_CONFIG_KEY_0: 'http.extraHeader',
  GIT_CONFIG_VALUE_0: `Authorization: Basic ${Buffer.from(`x-access-token:${token}`).toString('base64')}`,
});

const exists = (p: string) =>
  stat(p).then(
    () => true,
    () => false,
  );

export function createMirrors(options: MirrorOptions): Mirrors {
  const remoteUrl = options.remoteUrl ?? gitRemoteFor('https://api.github.com');
  const locks = new Map<string, Promise<unknown>>();

  /** Runs `fn` after every earlier call for the same key (per-repository serialization in this process). */
  function serialized<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = locks.get(key) ?? Promise.resolve();
    const next = prev.then(fn, fn);
    const tail = next.catch(() => undefined);
    locks.set(key, tail);
    void tail.then(() => {
      if (locks.get(key) === tail) locks.delete(key);
    });
    return next;
  }

  async function env(repo: MirrorRepo) {
    return options.token ? authEnv(await options.token(repo)) : {};
  }

  function mirrorPath(repoId: string) {
    if (!/^repo_[0-9A-Z]+$/.test(repoId)) throw new Error('invalid repository id');
    return join(options.workdir, 'repos', `${repoId}.git`);
  }

  async function sync(repo: MirrorRepo, refs: { pr?: number; need?: readonly string[] } = {}) {
    if (!/^[^/\s]+\/[^/\s]+$/.test(repo.fullName)) throw new Error('invalid repository name');
    const path = mirrorPath(repo.repoId);
    return serialized(path, async () => {
      const auth = await env(repo);
      if (!(await exists(join(path, 'HEAD')))) {
        await rm(path, { recursive: true, force: true });
        await mkdir(join(options.workdir, 'repos'), { recursive: true });
        await git(
          options.workdir,
          ['clone', '--quiet', '--bare', '--', remoteUrl(repo.fullName), path],
          {
            timeoutMs: CLONE_TIMEOUT_MS,
            env: auth,
          },
        );
      }
      // The stored remote stays the token-free URL (a repository rename updates it).
      await git(path, ['remote', 'set-url', 'origin', remoteUrl(repo.fullName)]);
      const { name } = await defaultBranchName(path);
      const specs = [`+refs/heads/${name}:refs/heads/${name}`];
      if (refs.pr !== undefined) specs.push(`+refs/pull/${refs.pr}/head:refs/pull/${refs.pr}/head`);
      await git(path, ['fetch', '--quiet', '--no-tags', 'origin', ...specs], {
        timeoutMs: FETCH_TIMEOUT_MS,
        env: auth,
      });
      const missing: string[] = [];
      for (const sha of refs.need ?? []) {
        if (!SHA.test(sha)) throw new Error('invalid commit SHA');
        if (!(await hasCommit(path, sha))) missing.push(sha);
      }
      // A base that moved since the event (or a force-push) can leave a commit unreachable from the fetched refs.
      if (missing.length)
        await git(path, ['fetch', '--quiet', '--no-tags', 'origin', ...missing], {
          timeoutMs: FETCH_TIMEOUT_MS,
          env: auth,
        });
      return path;
    });
  }

  async function hasCommit(path: string, sha: string) {
    return git(path, ['cat-file', '-e', `${sha}^{commit}`]).then(
      () => true,
      () => false,
    );
  }

  async function defaultBranchName(path: string): Promise<{ name: string }> {
    // A bare clone points HEAD at the remote's default branch.
    const ref = (await git(path, ['symbolic-ref', 'HEAD'])).trim();
    return { name: ref.replace(/^refs\/heads\//, '') };
  }

  return {
    sync,
    async defaultBranch(path) {
      const { name } = await defaultBranchName(path);
      const head = (
        await git(path, ['rev-parse', '--verify', `refs/heads/${name}^{commit}`])
      ).trim();
      return { name, head };
    },
    async mergeBase(path, a, b) {
      return (await git(path, ['merge-base', '--end-of-options', a, b])).trim();
    },
    async commitTime(path, sha) {
      return Number(
        (await git(path, ['show', '-s', '--format=%ct', '--end-of-options', sha])).trim(),
      );
    },
    async ancestors(path, sha, limit) {
      try {
        const out = await git(path, ['rev-list', `--max-count=${limit}`, '--end-of-options', sha]);
        return out.split('\n').filter((l) => /^[0-9a-f]{40}$/.test(l));
      } catch {
        return []; // an unknown commit
      }
    },
    async commitCount(path) {
      return Number((await git(path, ['rev-list', '--first-parent', '--count', 'HEAD'])).trim());
    },
    async remove(repoId) {
      const path = mirrorPath(repoId);
      await serialized(path, () => rm(path, { recursive: true, force: true }));
    },
  };
}
