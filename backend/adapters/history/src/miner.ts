// The miner: one pass over a repository's default-branch history → mined commits and bug links.
// I/O (git, optional GitHub) around the pure modules; deterministic for the same repository and inputs.
import { blame, fixDiff, readLog, readParents } from './git-history.js';
import { memoIssueSource, type IssueSource } from './issue-source.js';
import { mineCommits, type MinedCommit, type Subjects } from './pure/commits.js';
import { compileFilters, DEFAULT_FILTER_CONFIG, type FilterConfig } from './pure/filters.js';
import { classifyFix, DEFAULT_BUG_LABEL, type FixClass, type IssueFact } from './pure/fixes.js';
import {
  compareLinks,
  DEFAULT_HOTFIX_CONFIG,
  hotfixLinks,
  linkCommit,
  revertLinks,
  type BugLink,
  type HotfixConfig,
  type LinkCommit,
} from './pure/links.js';
import { mainlineOwners } from './pure/mainline.js';
import {
  blameRanges,
  isIgnorableLine,
  parseBlamePorcelain,
  removedLines,
  szzLinks,
  type BlamedLine,
} from './pure/szz.js';

export interface MineOptions {
  repo: string;
  /** Default-branch head to mine up to (inclusive). */
  head: string;
  /** Incremental: the last mined commit; only commits after it are read. */
  since?: { sha: string; seq: number };
  /**
   * Incremental: already-stored commits from the last `hotfix.windowDays` (hotfix detection looks back) and the
   * stored mainline SHAs, oldest first (mainline ownership, revert targets).
   */
  prior?: { recent: readonly LinkCommit[]; shas: readonly string[] };
  filters?: FilterConfig;
  hotfix?: HotfixConfig;
  /** GitHub facts; omitted → offline (keyword tier only). */
  issues?: IssueSource;
  /** Upper bound on GitHub lookups per run (rate limits); further fix candidates stay keyword-tier. */
  maxIssueLookups?: number;
  /** Parallel `git blame` processes. */
  concurrency?: number;
}

export interface MineTimings {
  logMs: number;
  parentsMs: number;
  classifyMs: number;
  szzMs: number;
  totalMs: number;
}

export interface MineStats {
  commits: number;
  excluded: Record<string, number>;
  fixes: Record<FixClass['tier'], number>;
  links: Record<BugLink['method'], number>;
  blamedFiles: number;
  issueLookups: number;
  issueError: string | null;
}

export interface MineResult {
  commits: MinedCommit[];
  fixes: Map<string, FixClass>;
  links: BugLink[];
  stats: MineStats;
  timings: MineTimings;
}

const now = () => performance.now();

async function pool<T>(
  items: readonly T[],
  size: number,
  fn: (item: T) => Promise<void>,
): Promise<void> {
  let next = 0;
  const run = async () => {
    while (next < items.length) {
      const item = items[next++]!;
      await fn(item);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(size, items.length)) }, run));
}

interface Classified {
  fixes: Map<string, FixClass>;
  /** Set when GitHub failed (rate limit, outage): later commits were classified offline. */
  issueError: string | null;
}

async function classifyAll(
  commits: readonly MinedCommit[],
  source: (IssueSource & { calls: () => number }) | undefined,
  maxLookups: number,
): Promise<Classified> {
  const fixes = new Map<string, FixClass>();
  let issueError: string | null = null;
  for (const c of commits) {
    if (c.excludedReason !== null || c.flags.isRevert) continue;
    // Only fix candidates are looked up (rate limits): a commit with no fix wording is never a fix.
    const candidate =
      c.flags.fixKeyword || c.flags.fixRefs.length > 0 || c.flags.closingIssues.length > 0;
    let linked: number[] = [];
    const facts = new Map<number, IssueFact>();
    if (source && candidate && issueError === null && source.calls() < maxLookups) {
      try {
        const prs = c.flags.prNumber !== null ? [c.flags.prNumber] : await source.pullsOf(c.sha);
        for (const pr of prs) linked.push(...(await source.linkedIssues(pr)));
        linked = [...new Set(linked)].sort((a, b) => a - b);
        for (const n of new Set([...linked, ...c.flags.fixRefs, ...c.flags.closingIssues])) {
          const fact = await source.issue(n);
          if (fact) facts.set(n, fact);
        }
      } catch (error) {
        // Never fail mining on GitHub: this and later commits fall back to message tiers.
        issueError = error instanceof Error ? error.message : String(error);
        linked = [];
        facts.clear();
      }
    }
    const cls = classifyFix(c.flags, linked, facts);
    if (cls) fixes.set(c.sha, cls);
  }
  return { fixes, issueError };
}

/**
 * SZZ step 4: inducing commits whose subject records no PR number (rebase merges, direct pushes) are mapped to their
 * PR through GitHub (`commits/{sha}/pulls`), within the run's lookup cap. The number is stored on the commit
 * (`commits.pr_number`), which is the cache across runs. Returns the GitHub error that stopped lookups, if any.
 */
async function inducingPrs(
  commits: readonly MinedCommit[],
  links: readonly BugLink[],
  source: (IssueSource & { calls: () => number }) | undefined,
  maxLookups: number,
  earlierError: string | null,
): Promise<string | null> {
  if (!source || earlierError !== null) return null;
  const bySha = new Map(commits.map((c) => [c.sha, c]));
  const missing = [...new Set(links.map((l) => l.inducingSha))]
    .sort()
    .map((sha) => bySha.get(sha))
    .filter((c): c is MinedCommit => c !== undefined && c.flags.prNumber === null);
  for (const c of missing) {
    if (source.calls() >= maxLookups) break;
    try {
      const prs = await source.pullsOf(c.sha);
      if (prs.length > 0) c.flags.prNumber = prs[0]!;
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  }
  return null;
}

async function szzFor(
  repo: string,
  fix: MinedCommit,
  cls: FixClass,
  owners: ReadonlyMap<string, string>,
): Promise<{ links: BugLink[]; files: number }> {
  const parent = fix.parents[0];
  if (!parent || fix.counted.length === 0) return { links: [], files: 0 };
  // Blame the parent-side paths of counted files (renamed files are blamed under their old name).
  const paths = fix.files.filter((f) => !f.excluded && !f.whitespaceOnly && f.status !== 'A');
  if (paths.length === 0) return { links: [], files: 0 };
  const diff = await fixDiff(repo, parent, fix.sha, [
    ...new Set(paths.flatMap((f) => (f.oldPath ? [f.oldPath, f.path] : [f.path]))),
  ]);
  const blamed = new Map<string, BlamedLine[]>();
  for (const [path, lines] of [...removedLines(diff)].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const keep = lines.filter((l) => !isIgnorableLine(path, l.text)).map((l) => l.line);
    if (keep.length === 0) continue;
    try {
      blamed.set(path, parseBlamePorcelain(await blame(repo, parent, path, blameRanges(keep))));
    } catch {
      // A path git cannot blame at the parent (submodule, odd rename) contributes nothing; never guessed.
    }
  }
  return {
    links: szzLinks({ fixSha: fix.sha, fixCommittedAt: fix.committedAt, fix: cls, blamed, owners }),
    files: blamed.size,
  };
}

/** Mines `options.head` (fully, or after `options.since`). */
export async function mineRepo(options: MineOptions): Promise<MineResult> {
  const started = now();
  let t = now();
  const raw = await readLog(options.repo, options.head, options.since?.sha);
  const subjects: Subjects = new Map();
  const commits = mineCommits(raw, {
    startSeq: options.since ? options.since.seq + 1 : 0,
    filters: compileFilters(options.filters ?? DEFAULT_FILTER_CONFIG),
    subjects,
  });
  const logMs = now() - t;

  t = now();
  // Full ancestry every run (cheap: `%H %P` only), so a feature-branch commit merged before `since` still maps to
  // its merge on the mainline.
  const parents = await readParents(options.repo, options.head);
  const owners = mainlineOwners(
    [...(options.prior?.shas ?? []), ...commits.map((c) => c.sha)],
    parents,
  );
  const parentsMs = now() - t;

  t = now();
  const source = options.issues ? memoIssueSource(options.issues) : undefined;
  const maxLookups = options.maxIssueLookups ?? 2_000;
  const { fixes, issueError } = await classifyAll(commits, source, maxLookups);
  const reverts = revertLinks(commits, owners, subjects);
  const hotfixCommits = [...(options.prior?.recent ?? []), ...commits.map(linkCommit)];
  const hotfixes = hotfixLinks(hotfixCommits, fixes, options.hotfix ?? DEFAULT_HOTFIX_CONFIG);
  const classifyMs = now() - t;

  t = now();
  const szz: BugLink[] = [];
  let blamedFiles = 0;
  const fixCommits = commits.filter((c) => fixes.has(c.sha));
  const results = new Map<string, { links: BugLink[]; files: number }>();
  await pool(fixCommits, options.concurrency ?? 8, async (c) => {
    results.set(c.sha, await szzFor(options.repo, c, fixes.get(c.sha)!, owners));
  });
  for (const c of fixCommits) {
    const r = results.get(c.sha)!;
    szz.push(...r.links);
    blamedFiles += r.files;
  }
  const szzMs = now() - t;

  const links = [...reverts, ...hotfixes, ...szz].sort(compareLinks);
  const lookupError = await inducingPrs(commits, links, source, maxLookups, issueError);
  const excluded: Record<string, number> = {};
  for (const c of commits)
    if (c.excludedReason) excluded[c.excludedReason] = (excluded[c.excludedReason] ?? 0) + 1;
  const fixCounts = { linked_issue: 0, referenced_issue: 0, keyword: 0 };
  for (const f of fixes.values()) fixCounts[f.tier] += 1;
  const linkCounts = { szz: 0, revert: 0, hotfix: 0 };
  for (const l of links) linkCounts[l.method] += 1;
  return {
    commits,
    fixes,
    links,
    stats: {
      commits: commits.length,
      excluded,
      fixes: fixCounts,
      links: linkCounts,
      blamedFiles,
      issueLookups: source?.calls() ?? 0,
      issueError: issueError ?? lookupError,
    },
    timings: { logMs, parentsMs, classifyMs, szzMs, totalMs: now() - started },
  };
}

export { DEFAULT_BUG_LABEL };
