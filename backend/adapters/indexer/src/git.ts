// Git plumbing through the `git` CLI (execa). Read-only except clone/checkout in job directories.
import { execa } from 'execa';

import { IndexerError } from './errors.js';

const DEFAULT_TIMEOUT_MS = 10 * 60_000;

export async function git(
  cwd: string,
  args: readonly string[],
  options: { timeoutMs?: number } = {},
): Promise<string> {
  try {
    const { stdout } = await execa('git', args, {
      cwd,
      timeout: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      maxBuffer: 1024 * 1024 * 1024,
      stripFinalNewline: false,
      env: { GIT_TERMINAL_PROMPT: '0', GIT_LFS_SKIP_SMUDGE: '1' },
    });
    return stdout;
  } catch (cause) {
    throw new IndexerError(`git ${args[0]} failed`, { cwd, args: args.slice(0, 4) }, { cause });
  }
}

/** Blobless clone (history without file contents; blobs are fetched lazily on checkout / show). */
export async function cloneBlobless(url: string, dir: string): Promise<void> {
  await git('.', ['clone', '--quiet', '--filter=blob:none', '--no-checkout', url, dir], {
    timeoutMs: 30 * 60_000,
  });
}

export async function checkout(dir: string, commit: string): Promise<void> {
  await git(dir, ['-c', 'advice.detachedHead=false', 'checkout', '--quiet', '--force', commit], {
    timeoutMs: 30 * 60_000,
  });
  await git(dir, ['clean', '-fdxq', '-e', 'node_modules']);
}

export async function addWorktree(dir: string, path: string, commit: string): Promise<void> {
  await git(dir, ['worktree', 'add', '--force', '--detach', path, commit], {
    timeoutMs: 30 * 60_000,
  });
}

export async function removeWorktree(dir: string, path: string): Promise<void> {
  await git(dir, ['worktree', 'remove', '--force', path]);
}

/** Files tracked at `commit` (repo-relative, sorted). */
export async function listFiles(dir: string, commit: string): Promise<string[]> {
  const out = await git(dir, ['ls-tree', '-r', '--name-only', '-z', commit]);
  return out.split('\0').filter(Boolean).sort();
}

/** File content at a commit, or null when the path does not exist there. */
export async function showFile(dir: string, commit: string, path: string): Promise<string | null> {
  try {
    return await git(dir, ['show', `${commit}:${path}`]);
  } catch {
    return null;
  }
}

/** `git diff -U0 -M` between two commits (input for the diff reader). */
export const diffU0 = (dir: string, from: string, to: string) =>
  git(dir, ['diff', '-U0', '-M', '--no-color', '--no-ext-diff', from, to]);

export interface CommitEntry {
  sha: string;
  parents: string[];
  subject: string;
  committedAt: string;
}

/** First-parent history ending at `until` (newest first). */
export async function firstParentLog(
  dir: string,
  until: string,
  limit: number,
): Promise<CommitEntry[]> {
  const out = await git(dir, [
    'log',
    '--first-parent',
    `-n${limit}`,
    '--format=%H%x1f%P%x1f%cI%x1f%s%x1e',
    until,
  ]);
  return out
    .split('\x1e')
    .map((r) => r.trim())
    .filter(Boolean)
    .map((r) => {
      const [sha = '', parents = '', committedAt = '', subject = ''] = r.split('\x1f');
      return { sha, parents: parents.split(' ').filter(Boolean), committedAt, subject };
    });
}

export const countCommits = async (dir: string, range: string) =>
  Number((await git(dir, ['rev-list', '--count', range])).trim());

/** PR number from a squash-merge (`… (#123)`) or merge-commit (`Merge pull request #123`) subject. */
export function prNumberFromSubject(subject: string): number | null {
  const m = /\(#(\d+)\)\s*$/.exec(subject) ?? /^Merge pull request #(\d+)/.exec(subject);
  return m ? Number(m[1]) : null;
}
