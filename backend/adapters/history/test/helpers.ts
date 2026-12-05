// Synthetic history builders for pure tests.
import type { MinedCommit } from '../src/pure/commits.js';
import { messageFlags } from '../src/pure/messages.js';
import type { HistoryCommit } from '../src/pure/view.js';

export const sha = (n: number) => n.toString(16).padStart(40, '0');
export const DAY = 86_400;
export const T0 = 1_700_000_000;

/** One raw `git log` record in the exact layout of LOG_ARGS. */
export function logRecord(input: {
  sha: string;
  parents?: string[];
  ct?: number;
  email?: string;
  name?: string;
  message?: string;
  raw?: string[];
  numstat?: string[];
}): string {
  const header = [
    input.sha,
    (input.parents ?? []).join(' '),
    String(input.ct ?? T0),
    String(input.ct ?? T0),
    input.email ?? 'dev@example.com',
    input.name ?? 'Dev',
    `${input.message ?? 'change'}\n`,
  ].join('\x1f');
  return `\x1e${header}\x1f\0\n${[...(input.raw ?? []), ...(input.numstat ?? [])].join('\0')}${
    (input.raw ?? []).length + (input.numstat ?? []).length > 0 ? '\0' : ''
  }`;
}

export const rawM = (path: string, status = 'M') =>
  `:100644 100644 aaaaaaa bbbbbbb ${status}\0${path}`;

export function mined(
  n: number,
  files: string[],
  extra: Partial<MinedCommit> & { message?: string } = {},
): MinedCommit {
  const { message, ...rest } = extra;
  return {
    sha: sha(n),
    parents: n > 1 ? [sha(n - 1)] : [],
    seq: n,
    committedAt: T0 + n * DAY,
    authoredAt: T0 + n * DAY,
    authorKey: 'dev@example.com',
    isBot: false,
    isMass: false,
    excludedReason: null,
    flags: messageFlags(message ?? 'change'),
    files: files.map((path) => ({
      path,
      oldPath: null,
      status: 'M',
      added: 1,
      deleted: 1,
      whitespaceOnly: false,
      excluded: false,
    })),
    counted: [...files].sort(),
    ...rest,
  };
}

export const hc = (c: MinedCommit): HistoryCommit => ({
  sha: c.sha,
  seq: c.seq,
  committedAt: c.committedAt,
  prNumber: c.flags.prNumber,
  counted: c.counted,
  renames: c.files
    .filter((f) => f.status === 'R' && f.oldPath)
    .map((f) => [f.oldPath!, f.path] as const),
});
