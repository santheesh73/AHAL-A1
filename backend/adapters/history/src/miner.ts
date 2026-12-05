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
  prior?: {
    recent: readonly LinkCommit[];
    shas: readonly string[];
    /** Stored commits whose PR is already known (subject or an earlier GitHub lookup). */
    withPr: readonly string[];
  };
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
  /** Files git could not blame. */
  szzSkippedFiles: number;
  /** Fixes whose `git diff` failed (no SZZ links for them). */
  szzFailedFixes: number;
  issueLookups: number;
  issueError: string | null;
}

export interface MineResult {
  commits: MinedCommit[];
  fixes: Map<string, FixClass>;
  links: BugLink[];
  /** Inducing commits mapped to a PR through GitHub in this run (SZZ step 4). */
  prLookups: Map<string, number>;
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

/** A PR merged more than this long after a commit is a backport / release PR, not the one that landed it. */
const PR_MERGE_SLACK_S = 86_400;

interface LookedUp {
  linked: number[];
  facts: Map<number, IssueFact>;
  /** When the PR → issue linkage became knowable: the latest merge time of the PRs used. */
  prKnownAt: number;
}

async function lookUp(c: MinedCommit, source: IssueSource): Promise<LookedUp> {
  const prs =
    c.flags.prNumber !== null
      ? [{ number: c.flags.prNumber, mergedAt: c.committedAt }]
      : (await source.pullsOf(c.sha)).filter((p) => p.mergedAt <= c.committedAt + PR_MERGE_SLACK_S);
  const linked = new Set<number>();
  for (const pr of prs) for (const n of await source.linkedIssues(pr.number)) linked.add(n);
  const facts = new Map<number, IssueFact>();
  for (const n of new Set([...linked, ...c.flags.fixRefs, ...c.flags.closingIssues])) {
    const fact = await source.issue(n);
    if (fact) facts.set(n, fact);
  }
  return {
    linked: [...linked].sort((a, b) => a - b),
    facts,
    prKnownAt: Math.max(c.committedAt, ...prs.map((p) => p.mergedAt)),
  };
}

interface Classified {
  fixes: Map<string, FixClass>;
  /** Set when GitHub failed (rate limit, outage): the remaining commits were classified offline. */
  issueError: string | null;
}

/**
 * Fix classification. With GitHub, lookups are spent newest first — fix candidates (fix wording or `#n`
 * references) before other commits with a PR (whose PR may close a bug issue) — until the cap; the rest is
 * classified from messages only.
 */
async function classifyAll(
  commits: readonly MinedCommit[],
  source: (IssueSource & { calls: () => number }) | undefined,
  maxLookups: number,
): Promise<Classified> {
  const eligible = commits.filter((c) => c.excludedReason === null && !c.flags.isRevert);
  const looked = new Map<string, LookedUp>();
  let issueError: string | null = null;
  if (source) {
    const candidate = (c: MinedCommit) =>
      c.flags.fixKeyword || c.flags.fixRefs.length > 0 || c.flags.closingIssues.length > 0;
    const order = [
      ...eligible.filter(candidate).reverse(),
      ...eligible.filter((c) => !candidate(c) && c.flags.prNumber !== null).reverse(),
    ];
    for (const c of order) {
      if (source.calls() >= maxLookups) break;
      try {
        looked.set(c.sha, await lookUp(c, source));
      } catch (error) {
        // Never fail mining on GitHub: the remaining commits fall back to message tiers.
        issueError = error instanceof Error ? error.message : String(error);
        break;
      }
    }
  }
  const fixes = new Map<string, FixClass>();
  for (const c of eligible) {
    const l = looked.get(c.sha);
    const cls = classifyFix(c.flags, l?.linked ?? [], l?.facts ?? new Map<number, IssueFact>());
    if (!cls) continue;
    // A linked issue is known only once the PR that links it was merged.
    if (l && cls.tier === 'linked_issue')
      cls.labelKnownAt = Math.max(cls.labelKnownAt ?? c.committedAt, l.prKnownAt);
    fixes.set(c.sha, cls);
  }
  return { fixes, issueError };
}

/**
 * SZZ step 4: inducing commits with no known PR (no `(#n)` subject, not looked up before) are mapped to the PR that
 * merged them through GitHub (`commits/{sha}/pulls`, earliest merge), within the run's lookup cap. The result is
 * stored separately from the subject's PR number (`commits.github_pr`: the cache across runs) and is not used for
 * hotfix detection, so incremental and full mining agree.
 */
async function inducingPrs(
  links: readonly BugLink[],
  known: ReadonlySet<string>,
  source: (IssueSource & { calls: () => number }) | undefined,
  maxLookups: number,
): Promise<{ prs: Map<string, number>; error: string | null }> {
  const prs = new Map<string, number>();
  if (!source) return { prs, error: null };
  const missing = [...new Set(links.map((l) => l.inducingSha))].filter((s) => !known.has(s)).sort();
  for (const sha of missing) {
    if (source.calls() >= maxLookups) break;
    try {
      const found = await source.pullsOf(sha);
      if (found.length > 0) prs.set(sha, found[0]!.number);
    } catch (error) {
      return { prs, error: error instanceof Error ? error.message : String(error) };
    }
  }
  return { prs, error: null };
}

interface SzzOutcome {
  links: BugLink[];
  files: number;
  /** Files git could not blame, and fixes whose diff failed (never guessed: they contribute nothing). */
  skippedFiles: number;
  failed: boolean;
}

async function szzFor(
  repo: string,
  fix: MinedCommit,
  cls: FixClass,
  owners: ReadonlyMap<string, string>,
): Promise<SzzOutcome> {
  const none: SzzOutcome = { links: [], files: 0, skippedFiles: 0, failed: false };
  const parent = fix.parents[0];
  if (!parent || fix.counted.length === 0) return none;
  // Blame the parent-side paths of counted files (renamed files are blamed under their old name).
  const paths = fix.files.filter((f) => !f.excluded && !f.whitespaceOnly && f.status !== 'A');
  if (paths.length === 0) return none;
  let diff: string;
  try {
    diff = await fixDiff(repo, parent, fix.sha, [
      ...new Set(paths.flatMap((f) => (f.oldPath ? [f.oldPath, f.path] : [f.path]))),
    ]);
  } catch {
    // Timeout, oversized output or a missing object: this fix contributes no SZZ links; the run goes on.
    return { ...none, failed: true };
  }
  const blamed = new Map<string, BlamedLine[]>();
  let skippedFiles = 0;
  for (const [path, lines] of [...removedLines(diff)].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const keep = lines.filter((l) => !isIgnorableLine(path, l.text)).map((l) => l.line);
    if (keep.length === 0) continue;
    try {
      blamed.set(path, parseBlamePorcelain(await blame(repo, parent, path, blameRanges(keep))));
    } catch {
      // A path git cannot blame at the parent (submodule, odd rename) contributes nothing; never guessed.
      skippedFiles += 1;
    }
  }
  return {
    links: szzLinks({ fixSha: fix.sha, fixCommittedAt: fix.committedAt, fix: cls, blamed, owners }),
    files: blamed.size,
    skippedFiles,
    failed: false,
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
  let szzSkippedFiles = 0;
  let szzFailedFixes = 0;
  const fixCommits = commits.filter((c) => fixes.has(c.sha));
  const results = new Map<string, SzzOutcome>();
  await pool(fixCommits, options.concurrency ?? 8, async (c) => {
    results.set(c.sha, await szzFor(options.repo, c, fixes.get(c.sha)!, owners));
  });
  for (const c of fixCommits) {
    const r = results.get(c.sha)!;
    szz.push(...r.links);
    blamedFiles += r.files;
    szzSkippedFiles += r.skippedFiles;
    if (r.failed) szzFailedFixes += 1;
  }
  const szzMs = now() - t;

  const links = [...reverts, ...hotfixes, ...szz].sort(compareLinks);
  const known = new Set([
    ...(options.prior?.withPr ?? []),
    ...commits.filter((c) => c.flags.prNumber !== null).map((c) => c.sha),
  ]);
  const lookups =
    issueError === null
      ? await inducingPrs(links, known, source, maxLookups)
      : { prs: new Map<string, number>(), error: null };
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
    prLookups: lookups.prs,
    stats: {
      commits: commits.length,
      excluded,
      fixes: fixCounts,
      links: linkCounts,
      blamedFiles,
      szzSkippedFiles,
      szzFailedFixes,
      issueLookups: source?.calls() ?? 0,
      issueError: issueError ?? lookups.error,
    },
    timings: { logMs, parentsMs, classifyMs, szzMs, totalMs: now() - started },
  };
}

export { DEFAULT_BUG_LABEL };
