// Parser for one `git log` stream (pure). The I/O layer runs exactly LOG_ARGS and feeds the bytes here.
// Commit messages are read in memory only, to derive flags (revert, fix, PR number); they are never stored.

/** Record separator, field separator. A record is: header fields, `\x1f\0\n`, then raw and numstat entries. */
const RS = '\x1e';
const FS = '\x1f';

/**
 * `git log` arguments that produce what `parseLog` reads: the first-parent history of the default branch, merges
 * diffed against their first parent (a merged PR counts once), renames detected, `--raw` for status letters and
 * `--numstat -w` for line counts that ignore whitespace (a file with a raw entry but no numstat entry changed only
 * whitespace).
 */
export const LOG_ARGS = [
  'log',
  '--first-parent',
  '--diff-merges=first-parent',
  '-M',
  '-w',
  '--raw',
  '--numstat',
  '-z',
  '--no-color',
  '--no-ext-diff',
  '--no-textconv',
  `--format=${RS}%H${FS}%P${FS}%ct${FS}%at${FS}%aE${FS}%aN${FS}%B${FS}`,
] as const;

export type FileStatus = 'A' | 'M' | 'D' | 'R' | 'C' | 'T';

export interface RawFileChange {
  path: string;
  /** Source path of a rename or copy. */
  oldPath: string | null;
  status: FileStatus;
  /** Lines added / deleted ignoring whitespace; null for binary files. 0/0 when only whitespace changed. */
  added: number | null;
  deleted: number | null;
  /** True when the only change was whitespace (a raw entry without a numstat entry). */
  whitespaceOnly: boolean;
}

export interface RawCommit {
  sha: string;
  parents: string[];
  /** Committer time, unix seconds. */
  committedAt: number;
  /** Author time, unix seconds. */
  authoredAt: number;
  authorEmail: string;
  authorName: string;
  /** Full message, in memory only. */
  message: string;
  files: RawFileChange[];
}

const SHA = /^[0-9a-f]{40}$/;
const NUMSTAT = /^(\d+|-)\t(\d+|-)\t([\s\S]*)$/;

export class LogParseError extends Error {}

function parseHeader(header: string): Omit<RawCommit, 'files'> {
  const fields = header.split(FS);
  // sha, parents, ct, at, email, name, ...message (a message could contain FS; it is the last field).
  if (fields.length < 7) throw new LogParseError('truncated commit header');
  const [sha, parents, ct, at, email, name] = fields as [
    string,
    string,
    string,
    string,
    string,
    string,
  ];
  if (!SHA.test(sha)) throw new LogParseError(`bad commit sha ${JSON.stringify(sha.slice(0, 50))}`);
  return {
    sha,
    parents: parents === '' ? [] : parents.split(' '),
    committedAt: Number(ct),
    authoredAt: Number(at),
    authorEmail: email,
    authorName: name,
    message: fields.slice(6).join(FS),
  };
}

function parseEntries(tokens: readonly string[]): RawFileChange[] {
  const raw = new Map<string, RawFileChange>();
  const order: string[] = [];
  const counts = new Map<string, { added: number | null; deleted: number | null }>();
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!.replace(/^\n+/, '');
    if (token === '') continue;
    if (token.startsWith(':')) {
      const status = token.split(' ').pop() ?? '';
      const letter = status[0] as FileStatus;
      if (letter === 'R' || letter === 'C') {
        const oldPath = tokens[++i]!;
        const path = tokens[++i]!;
        raw.set(path, {
          path,
          oldPath,
          status: letter,
          added: 0,
          deleted: 0,
          whitespaceOnly: false,
        });
        order.push(path);
      } else {
        const path = tokens[++i]!;
        const s: FileStatus = 'AMDT'.includes(letter) ? letter : 'M';
        raw.set(path, {
          path,
          oldPath: null,
          status: s,
          added: 0,
          deleted: 0,
          whitespaceOnly: false,
        });
        order.push(path);
      }
      continue;
    }
    const m = NUMSTAT.exec(token);
    if (!m) throw new LogParseError(`unexpected log entry ${JSON.stringify(token.slice(0, 50))}`);
    const value = {
      added: m[1] === '-' ? null : Number(m[1]),
      deleted: m[2] === '-' ? null : Number(m[2]),
    };
    if (m[3] === '') {
      i += 2; // rename/copy: old and new path follow
      counts.set(tokens[i]!, value);
    } else counts.set(m[3]!, value);
  }
  return order.map((path) => {
    const entry = raw.get(path)!;
    const c = counts.get(path);
    if (c) return { ...entry, added: c.added, deleted: c.deleted };
    // No numstat entry under -w: nothing but whitespace changed (a pure rename still has a 0/0 entry).
    return { ...entry, whitespaceOnly: entry.status === 'M' || entry.status === 'T' };
  });
}

/**
 * A record starts at RS followed by a full SHA and FS. Splitting only there keeps a stray RS inside a commit message
 * (customer-controlled bytes) from breaking the stream for good.
 */
const RECORD_START = new RegExp(`${RS}(?=[0-9a-f]{40}${FS})`, 'g');

/** Parses the complete output of `git log ${LOG_ARGS}` (newest first, as git prints it). */
export function parseLog(output: string): RawCommit[] {
  const commits: RawCommit[] = [];
  for (const record of output.split(RECORD_START)) {
    if (record === '') continue;
    const end = record.indexOf(`${FS}\0`);
    if (end < 0) throw new LogParseError('commit record without header terminator');
    const header = parseHeader(record.slice(0, end));
    const tokens = record.slice(end + 2).split('\0');
    commits.push({ ...header, files: parseEntries(tokens) });
  }
  return commits;
}

/**
 * Incremental parser for a streamed log: feed chunks, receive complete commits. A record is complete once the
 * next record starts (or at `end()`). Only new data is scanned for record starts (no rescans of a long record).
 */
export class LogStreamParser {
  private buffer = '';
  /** Buffer offset from which a record start has not been looked for yet. */
  private scanned = 0;

  push(chunk: string): RawCommit[] {
    this.buffer += chunk;
    // A record start spans 42 characters; back up so one split across chunks is still found.
    const re = new RegExp(RECORD_START.source, 'g');
    re.lastIndex = Math.max(1, this.scanned - 41);
    let last = -1;
    for (let m = re.exec(this.buffer); m; m = re.exec(this.buffer)) last = m.index;
    this.scanned = this.buffer.length;
    if (last <= 0) return [];
    const complete = this.buffer.slice(0, last);
    this.buffer = this.buffer.slice(last);
    this.scanned = this.buffer.length;
    return parseLog(complete);
  }

  end(): RawCommit[] {
    const rest = this.buffer;
    this.buffer = '';
    this.scanned = 0;
    return parseLog(rest);
  }
}
