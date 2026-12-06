// Git plumbing through the `git` CLI (execa). Read-only except clone/checkout in job directories.
// Every call: timeout, bounded output, allowlisted environment, and config that keeps repository- or
// host-controlled settings from executing anything (fsmonitor, hooks).
import { execa } from 'execa';

import { childEnv } from './env.js';
import { IndexerError } from './errors.js';

const DEFAULT_TIMEOUT_MS = 10 * 60_000;
const DEFAULT_MAX_BUFFER = 256 * 1024 * 1024;
const SAFE_CONFIG = [
  '-c',
  'core.fsmonitor=false',
  '-c',
  'core.hooksPath=/dev/null',
  '-c',
  'protocol.file.allow=user',
];

export async function git(
  cwd: string,
  args: readonly string[],
  options: {
    timeoutMs?: number;
    maxBuffer?: number;
    /** Extra environment (e.g. `GIT_CONFIG_*` auth for a fetch); never logged, never in errors. */
    env?: Record<string, string>;
  } = {},
): Promise<string> {
  try {
    const { stdout } = await execa('git', [...SAFE_CONFIG, ...args], {
      cwd,
      timeout: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      maxBuffer: options.maxBuffer ?? DEFAULT_MAX_BUFFER,
      stripFinalNewline: false,
      extendEnv: false,
      env: childEnv({ GIT_TERMINAL_PROMPT: '0', GIT_LFS_SKIP_SMUDGE: '1', ...options.env }),
    });
    return stdout;
  } catch (cause) {
    throw new IndexerError(`git ${args[0]} failed`, { cwd, args: args.slice(0, 4) }, { cause });
  }
}

/**
 * Streams `git` stdout to `onChunk` (decoded as UTF-8) instead of buffering it: for outputs that can exceed any
 * sensible buffer (the full `git log` of a 50k-commit repository). Same safety settings as `git`.
 */
export async function gitStream(
  cwd: string,
  args: readonly string[],
  onChunk: (chunk: string) => void,
  options: { timeoutMs?: number } = {},
): Promise<void> {
  const child = execa('git', [...SAFE_CONFIG, ...args], {
    cwd,
    timeout: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    buffer: false,
    stdout: 'pipe',
    stderr: 'ignore',
    extendEnv: false,
    env: childEnv({ GIT_TERMINAL_PROMPT: '0', GIT_LFS_SKIP_SMUDGE: '1' }),
  });
  const decoder = new TextDecoder('utf-8');
  try {
    for await (const chunk of child.stdout as AsyncIterable<Uint8Array>)
      onChunk(decoder.decode(chunk, { stream: true }));
    const tail = decoder.decode();
    if (tail) onChunk(tail);
    await child;
  } catch (cause) {
    child.kill();
    throw new IndexerError(`git ${args[0]} failed`, { cwd, args: args.slice(0, 4) }, { cause });
  }
}

/** Blobless clone (history without file contents; blobs are fetched lazily on checkout / show). */
export async function cloneBlobless(url: string, dir: string): Promise<void> {
  if (!/^https:\/\//.test(url))
    throw new IndexerError('only https clone URLs are allowed', { url });
  await git('.', ['clone', '--quiet', '--filter=blob:none', '--no-checkout', '--', url, dir], {
    timeoutMs: 30 * 60_000,
  });
}

export async function checkout(
  dir: string,
  commit: string,
  options: { keepNodeModules?: boolean } = {},
): Promise<void> {
  await git(dir, ['-c', 'advice.detachedHead=false', 'checkout', '--quiet', '--force', commit], {
    timeoutMs: 30 * 60_000,
  });
  await git(dir, ['clean', '-fdxq', ...(options.keepNodeModules ? ['-e', 'node_modules'] : [])]);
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

/** File content at a commit (≤ `maxBytes`), or null when the path does not exist there or is too large. */
export async function showFile(
  dir: string,
  commit: string,
  path: string,
  maxBytes = 2_000_000,
): Promise<string | null> {
  try {
    return await git(dir, ['show', `${commit}:${path}`], { maxBuffer: maxBytes });
  } catch {
    return null;
  }
}

/**
 * Makes sure the blobs of `paths` at `commit` are local (a blobless clone fetches them lazily), so later
 * reads measure parsing work, not network transfer.
 */
export async function prefetchBlobs(
  dir: string,
  commit: string,
  paths: readonly string[],
): Promise<void> {
  if (paths.length === 0) return;
  for (const path of paths) await showFile(dir, commit, path);
}

/** `git diff -U0 -M` between two commits (input for the diff reader). */
export const diffU0 = (dir: string, from: string, to: string) =>
  git(dir, [
    'diff',
    '-U0',
    '-M',
    '--no-color',
    '--no-ext-diff',
    '--no-textconv',
    '--no-relative',
    // The reader expects `a/` and `b/` headers; the user's `diff.noprefix` / `diff.mnemonicPrefix` must not change them.
    '--src-prefix=a/',
    '--dst-prefix=b/',
    from,
    to,
  ]);

export const changedPaths = async (dir: string, from: string, to: string) =>
  (await git(dir, ['diff', '--name-only', '-M', from, to])).split('\n').filter(Boolean);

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
