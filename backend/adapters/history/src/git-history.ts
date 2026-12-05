// Git reads for mining. Every call goes through @ahal/indexer's hardened git wrapper (hooks and fsmonitor off,
// allowlisted environment, timeouts). Read-only.
import { git, gitStream } from '@ahal/indexer';

import { LOG_ARGS, LogStreamParser, type RawCommit } from './pure/log.js';

/** First-parent history of `head` (newest first), optionally only after `since` (exclusive). */
export async function readLog(repo: string, head: string, since?: string): Promise<RawCommit[]> {
  const parser = new LogStreamParser();
  const out: RawCommit[] = [];
  const range = since ? `${since}..${head}` : head;
  await gitStream(repo, [...LOG_ARGS, range, '--'], (chunk) => out.push(...parser.push(chunk)), {
    timeoutMs: 60 * 60_000,
  });
  out.push(...parser.end());
  return out;
}

/** Every commit reachable from `head` with its parents. */
export async function readParents(repo: string, head: string): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  let rest = '';
  await gitStream(repo, ['log', '--format=%H %P', head, '--'], (chunk) => {
    const lines = (rest + chunk).split('\n');
    rest = lines.pop() ?? '';
    for (const line of lines) {
      if (!line) continue;
      const [sha, ...parents] = line.split(' ');
      out.set(sha!, parents.filter(Boolean));
    }
  });
  if (rest) {
    const [sha, ...parents] = rest.split(' ');
    out.set(sha!, parents.filter(Boolean));
  }
  return out;
}

/** `git diff -U0 -w` of a fix against its first parent, limited to `files` (pinned a/ b/ prefixes). */
export const fixDiff = (repo: string, parent: string, fix: string, files: readonly string[]) =>
  git(repo, [
    'diff',
    '-U0',
    '-w',
    '-M',
    '--no-color',
    '--no-ext-diff',
    '--no-textconv',
    '--no-relative',
    '--src-prefix=a/',
    '--dst-prefix=b/',
    parent,
    fix,
    '--',
    ...files,
  ]);

/** `git blame --porcelain -w -M -C` of line ranges at `rev`. */
export const blame = (
  repo: string,
  rev: string,
  file: string,
  ranges: readonly (readonly [number, number])[],
) =>
  git(repo, [
    'blame',
    '--porcelain',
    '-w',
    '-M',
    '-C',
    ...ranges.flatMap(([a, b]) => ['-L', `${a},${b}`]),
    rev,
    '--',
    file,
  ]);

/** Whether `ancestor` is an ancestor of (or equal to) `rev`; false when either is unknown. */
export async function isAncestor(repo: string, ancestor: string, rev: string): Promise<boolean> {
  try {
    await git(repo, ['merge-base', '--is-ancestor', ancestor, rev]);
    return true;
  } catch {
    return false;
  }
}

/** The commit SHA a revision names. */
export async function resolveCommit(repo: string, rev: string): Promise<string> {
  return (await git(repo, ['rev-parse', '--verify', '--end-of-options', `${rev}^{commit}`])).trim();
}
