// GitHub REST facts for history mining (B3): which PR produced a commit, which issues a PR closes, and whether an
// issue is a bug — and since when. Structurally implements @ahal/history's IssueSource (no dependency on it).
// Only derived facts leave this module: issue/PR titles and bodies are read in memory and dropped.
// Uses Node's fetch (no SDK). A token is optional; without one GitHub allows 60 requests an hour.

export interface IssueFacts {
  number: number;
  /** Unix seconds. */
  createdAt: number;
  isBug: boolean;
  /** When a currently present bug label was last applied, unix seconds; null when not a bug. */
  bugLabeledAt: number | null;
}

export interface GitHubIssueSourceOptions {
  owner: string;
  repo: string;
  /** Sent as `Authorization: Bearer`; never logged. */
  token?: string;
  baseUrl?: string;
  fetch?: typeof fetch;
  bugLabel?: RegExp;
  /** Pages of issue events read to find when a bug label was applied (100 events a page). */
  maxEventPages?: number;
}

export class GitHubApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** Unix seconds when the rate limit resets, for 403/429 rate-limit responses. */
    readonly rateLimitReset: number | null,
  ) {
    super(message);
    this.name = 'GitHubApiError';
  }
  get rateLimited(): boolean {
    return this.rateLimitReset !== null;
  }
}

/** Same rule as @ahal/history's DEFAULT_BUG_LABEL (no dependency on it): the label is the word, not contains it. */
export const DEFAULT_BUG_LABEL =
  /^(?:[\w.-]+\s*[:/]\s*|[\w]-|\p{Extended_Pictographic}\s*)?(?:bug|defect|regression|crash)s?(?:\s*\p{Extended_Pictographic})?$/iu;
const CLOSING = /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s*:?\s+([\w.-]+\/[\w.-]+)?#(\d+)\b/gi;

const seconds = (iso: string) => Math.floor(Date.parse(iso) / 1000);

/** Issue numbers a PR body closes in the same repository (`fixes #1`, `closes owner/repo#2`). */
export function closingReferences(body: string, owner: string, repo: string): number[] {
  const out = new Set<number>();
  const self = `${owner}/${repo}`.toLowerCase();
  for (const m of body.matchAll(CLOSING)) {
    if (m[1] && m[1].toLowerCase() !== self) continue;
    out.add(Number(m[2]));
  }
  return [...out].sort((a, b) => a - b);
}

interface PullRef {
  number: number;
  merged_at: string | null;
}
interface PullBody {
  body: string | null;
}
interface IssueBody {
  number: number;
  created_at: string;
  pull_request?: unknown;
  labels: ({ name?: string } | string)[];
}
interface IssueEvent {
  event: string;
  created_at: string;
  label?: { name: string };
}

export function createGitHubIssueSource(options: GitHubIssueSourceOptions) {
  const base = (options.baseUrl ?? 'https://api.github.com').replace(/\/$/, '');
  const doFetch = options.fetch ?? fetch;
  const bugLabel = options.bugLabel ?? DEFAULT_BUG_LABEL;
  const repoPath = `/repos/${encodeURIComponent(options.owner)}/${encodeURIComponent(options.repo)}`;

  async function get<T>(path: string): Promise<T | null> {
    const res = await doFetch(`${base}${repoPath}${path}`, {
      headers: {
        accept: 'application/vnd.github+json',
        'x-github-api-version': '2022-11-28',
        'user-agent': 'ahal-history-miner',
        ...(options.token ? { authorization: `Bearer ${options.token}` } : {}),
      },
    });
    if (res.status === 404 || res.status === 410 || res.status === 422) return null;
    if (!res.ok) {
      const remaining = res.headers.get('x-ratelimit-remaining');
      const reset = res.headers.get('x-ratelimit-reset');
      const limited =
        (res.status === 403 || res.status === 429) &&
        (remaining === '0' || res.headers.has('retry-after'));
      throw new GitHubApiError(
        `GitHub ${res.status} for ${path}`,
        res.status,
        limited ? Number(reset ?? 0) : null,
      );
    }
    return (await res.json()) as T;
  }

  return {
    /** Merged PRs containing `sha`, earliest merge first (backport / release PRs included: callers filter). */
    async pullsOf(sha: string): Promise<{ number: number; mergedAt: number }[]> {
      const pulls = (await get<PullRef[]>(`/commits/${encodeURIComponent(sha)}/pulls`)) ?? [];
      return pulls
        .flatMap((p) =>
          p.merged_at === null ? [] : [{ number: p.number, mergedAt: seconds(p.merged_at) }],
        )
        .sort((a, b) => a.mergedAt - b.mergedAt || a.number - b.number);
    },

    async linkedIssues(pr: number): Promise<number[]> {
      const pull = await get<PullBody>(`/pulls/${pr}`);
      return pull?.body ? closingReferences(pull.body, options.owner, options.repo) : [];
    },

    async issue(number: number): Promise<IssueFacts | null> {
      const issue = await get<IssueBody>(`/issues/${number}`);
      if (!issue || issue.pull_request !== undefined) return null; // a PR number, not an issue
      const names = issue.labels.map((l) => (typeof l === 'string' ? l : (l.name ?? '')));
      const bugNames = new Set(names.filter((n) => bugLabel.test(n.trim())));
      const createdAt = seconds(issue.created_at);
      if (bugNames.size === 0) return { number, createdAt, isBug: false, bugLabeledAt: null };
      let labeledAt: number | null = null;
      let complete = false;
      for (let page = 1; page <= (options.maxEventPages ?? 5); page++) {
        const events =
          (await get<IssueEvent[]>(`/issues/${number}/events?per_page=100&page=${page}`)) ?? [];
        for (const e of events)
          if (e.event === 'labeled' && e.label && bugNames.has(e.label.name)) {
            const t = seconds(e.created_at);
            labeledAt = labeledAt === null ? t : Math.max(labeledAt, t);
          }
        if (events.length < 100) {
          complete = true;
          break;
        }
      }
      // Events beyond the page cap could hold a later re-label: the time is unknown.
      if (!complete) labeledAt = null;
      // A bug label whose application time cannot be found is not used: it could postdate any cutoff.
      if (labeledAt === null) return { number, createdAt, isBug: false, bugLabeledAt: null };
      return { number, createdAt, isBug: true, bugLabeledAt: labeledAt };
    },
  };
}
