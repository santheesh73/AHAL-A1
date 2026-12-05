// `ahal history …` (B3): mine a local repository's history into a file of derived facts (SHAs, times, paths, links
// — no messages, emails or source), read it at a cutoff, and export / score the SZZ audit sample.
import type { Command } from 'commander';

import type {
  AsOf,
  BugLink,
  HistoryCommit,
  HistoryView,
  IssueSource,
  MineOptions,
  MineResult,
} from '@ahal/history';

export const MINED_FORMAT = 'ahal-history/1';

/** What `history backfill --out` writes. */
export interface MinedFile {
  format: typeof MINED_FORMAT;
  head: string;
  commits: HistoryCommit[];
  links: BugLink[];
  stats: MineResult['stats'];
  timings: MineResult['timings'];
}

export interface HistoryDeps {
  mineRepo: (options: MineOptions) => Promise<MineResult>;
  historyCommit: (c: MineResult['commits'][number]) => HistoryCommit;
  historyView: (input: {
    commits: readonly HistoryCommit[];
    links: readonly BugLink[];
    asOf: AsOf;
    changedFiles: readonly string[];
  }) => HistoryView;
  sampleLinks: (links: readonly BugLink[], n: number) => BugLink[];
  auditCsv: (sample: readonly BugLink[], repoUrl: string | null) => string;
  scoreAudit: (csv: string) => unknown;
  /** GitHub facts for `--github owner/repo` (token from GITHUB_TOKEN, optional). */
  issueSource: (owner: string, repo: string) => IssueSource;
  readFile: (path: string) => Promise<string>;
  writeFile: (path: string, data: string) => Promise<void>;
}

/** Real dependencies, loaded on first use of a history command. */
export async function loadHistoryDeps(
  readFile: HistoryDeps['readFile'],
  writeFile: HistoryDeps['writeFile'],
): Promise<HistoryDeps> {
  const h = await import('@ahal/history');
  const gh = await import('@ahal/github');
  return {
    mineRepo: h.mineRepo,
    historyCommit: h.historyCommit,
    historyView: h.historyView,
    sampleLinks: (links, n) => h.sampleLinks(links, n),
    auditCsv: h.auditCsv,
    scoreAudit: (csv) => h.scoreAudit(csv),
    issueSource: (owner, repo) =>
      gh.createGitHubIssueSource({ owner, repo, token: process.env.GITHUB_TOKEN || undefined }),
    readFile,
    writeFile,
  };
}

interface Io {
  out: (line: string) => void;
  err: (line: string) => void;
  exit: (code: number) => never;
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const int = (v: string, name: string, min: number) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n < min) throw new Error(`${name} must be an integer ≥ ${min}`);
  return n;
};

export async function readMined(deps: HistoryDeps, path: string): Promise<MinedFile> {
  const mined = JSON.parse(await deps.readFile(path)) as Partial<MinedFile>;
  if (mined.format !== MINED_FORMAT) throw new Error(`${path} is not a mined history file`);
  return mined as MinedFile;
}

export function addHistoryCommands(
  program: Command,
  io: Io,
  deps: () => Promise<HistoryDeps>,
  failureCode: number,
): void {
  const history = program
    .command('history')
    .description('Mine git history: co-change, reverts, hotfixes and SZZ bug-inducing links (B3)');

  const run = async (fn: () => Promise<void>) => {
    try {
      await fn();
    } catch (e) {
      io.err(`error: ${message(e)}`);
      io.exit(failureCode);
    }
  };

  history
    .command('backfill')
    .description('Mine the default-branch history of a local repository (first-parent, read-only)')
    .requiredOption('--repo <path>', 'local git repository with full history')
    .option('--head <rev>', 'default-branch head to mine up to', 'HEAD')
    .option('--out <file>', `write the mined facts (${MINED_FORMAT}: SHAs, times, paths, links)`)
    .option(
      '--github <owner/repo>',
      'look up linked / referenced bug issues (GITHUB_TOKEN optional)',
    )
    .option('--max-lookups <n>', 'cap on GitHub requests', '2000')
    .option('--concurrency <n>', 'parallel git blame processes', '8')
    .option('--json', 'print stats and timings as JSON')
    .action(
      (flags: {
        repo: string;
        head: string;
        out?: string;
        github?: string;
        maxLookups: string;
        concurrency: string;
        json?: boolean;
      }) =>
        run(async () => {
          const d = await deps();
          let issues: IssueSource | undefined;
          if (flags.github) {
            const m = /^([\w.-]+)\/([\w.-]+)$/.exec(flags.github);
            if (!m) throw new Error('--github must be owner/repo');
            issues = d.issueSource(m[1]!, m[2]!);
          }
          const result = await d.mineRepo({
            repo: flags.repo,
            head: flags.head,
            issues,
            maxIssueLookups: int(flags.maxLookups, '--max-lookups', 0),
            concurrency: int(flags.concurrency, '--concurrency', 1),
          });
          const head = result.commits.at(-1)?.sha ?? '';
          if (flags.out) {
            const file: MinedFile = {
              format: MINED_FORMAT,
              head,
              commits: result.commits.map(d.historyCommit),
              links: result.links,
              stats: result.stats,
              timings: result.timings,
            };
            await d.writeFile(flags.out, `${JSON.stringify(file)}\n`);
          }
          const t = result.timings;
          if (flags.json)
            io.out(JSON.stringify({ head, stats: result.stats, timings: t }, null, 2));
          else {
            const s = result.stats;
            io.out(
              `mined ${s.commits} commits up to ${head.slice(0, 12)}: excluded ${JSON.stringify(s.excluded)}, ` +
                `fixes ${JSON.stringify(s.fixes)}, links ${JSON.stringify(s.links)}, GitHub lookups ${s.issueLookups}`,
            );
            if (s.issueError)
              io.err(`warning: GitHub lookups failed (${s.issueError}); message tiers used`);
          }
          io.err(
            `timings: log ${t.logMs.toFixed(0)} ms, parents ${t.parentsMs.toFixed(0)} ms, classify ` +
              `${t.classifyMs.toFixed(0)} ms, szz ${t.szzMs.toFixed(0)} ms, total ${t.totalMs.toFixed(0)} ms`,
          );
        }),
    );

  history
    .command('view')
    .description('What history says at a cutoff (only commits strictly before --as-of)')
    .requiredOption('--in <file>', `${MINED_FORMAT} file from history backfill`)
    .requiredOption('--as-of <sha>', 'cutoff commit (a mined commit; or give --as-of-time)')
    .option('--as-of-time <unix>', 'cutoff time when the commit is not in the file')
    .option('--file <path...>', 'changed files to report on')
    .action((flags: { in: string; asOf: string; asOfTime?: string; file?: string[] }) =>
      run(async () => {
        const d = await deps();
        const mined = await readMined(d, flags.in);
        const hit = mined.commits.find((c) => c.sha === flags.asOf);
        const timestamp = flags.asOfTime
          ? int(flags.asOfTime, '--as-of-time', 0)
          : hit?.committedAt;
        if (timestamp === undefined)
          throw new Error('--as-of is not a mined commit: give its time with --as-of-time');
        const view = d.historyView({
          commits: mined.commits,
          links: mined.links,
          asOf: { sha: flags.asOf, timestamp },
          changedFiles: flags.file ?? [],
        });
        io.out(JSON.stringify(view, null, 2));
      }),
    );

  const audit = history.command('audit').description('SZZ audit: sample links, then score labels');
  audit
    .command('export')
    .description('Write a deterministic sample of SZZ links as CSV for manual labelling')
    .requiredOption('--in <file>', `${MINED_FORMAT} file`)
    .requiredOption('--out <file>', 'CSV to write')
    .option('--n <n>', 'sample size', '100')
    .option('--repo-url <url>', 'https://github.com/owner/repo, for commit links in the CSV')
    .action((flags: { in: string; out: string; n: string; repoUrl?: string }) =>
      run(async () => {
        const d = await deps();
        const mined = await readMined(d, flags.in);
        if (flags.repoUrl && !/^https:\/\/[\w.-]+\/[\w.-]+\/[\w.-]+$/.test(flags.repoUrl))
          throw new Error('--repo-url must look like https://github.com/owner/repo');
        const sample = d.sampleLinks(mined.links, int(flags.n, '--n', 1));
        await d.writeFile(flags.out, d.auditCsv(sample, flags.repoUrl ?? null));
        io.out(
          `wrote ${sample.length} links to ${flags.out}: fill the "label" column with yes / no / unsure`,
        );
      }),
    );
  audit
    .command('score')
    .description('Agreement of a labelled audit CSV (target ≥ 90%)')
    .requiredOption('--in <file>', 'labelled CSV')
    .action((flags: { in: string }) =>
      run(async () => {
        const d = await deps();
        io.out(JSON.stringify(d.scoreAudit(await d.readFile(flags.in)), null, 2));
      }),
    );
}
