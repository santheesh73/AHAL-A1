import { Command } from 'commander';
import { describe, expect, it } from 'vitest';

import {
  auditCsv,
  historyCommit,
  historyView,
  sampleLinks,
  scoreAudit,
  type BugLink,
  type MineResult,
} from '@ahal/history';

import { addHistoryCommands, MINED_FORMAT, type HistoryDeps, type MinedFile } from './history.js';

class Exit extends Error {
  constructor(readonly code: number) {
    super(`exit ${code}`);
  }
}

const sha = (n: number) => n.toString(16).padStart(40, '0');
const T0 = 1_700_000_000;

const commit = (n: number, files: string[], at: number): MineResult['commits'][number] => ({
  sha: sha(n),
  parents: n > 1 ? [sha(n - 1)] : [],
  seq: n - 1,
  committedAt: at,
  authoredAt: at,
  authorKey: 'dev@example.invalid',
  isBot: false,
  isMass: false,
  excludedReason: null,
  flags: {
    prNumber: n,
    isRevert: false,
    revertsSha: null,
    closingIssues: [],
    fixRefs: [],
    fixKeyword: false,
  },
  files: files.map((path) => ({
    path,
    oldPath: null,
    status: 'M' as const,
    added: 1,
    deleted: 1,
    whitespaceOnly: false,
    excluded: false,
  })),
  counted: files,
});

const link = (fix: number, inducing: number, knownAt: number): BugLink => ({
  fixSha: sha(fix),
  inducingSha: sha(inducing),
  method: 'szz',
  confidence: 'low',
  files: ['a.ts'],
  knownAt,
  issueNumbers: [],
});

const mined: MineResult = {
  commits: [1, 2, 3, 4].map((n) => commit(n, ['a.ts', 'b.ts'], T0 + n * 100)),
  fixes: new Map(),
  links: [link(2, 1, T0 + 200), link(4, 3, T0 + 400)],
  prLookups: new Map(),
  stats: {
    commits: 4,
    excluded: {},
    fixes: { linked_issue: 0, referenced_issue: 0, keyword: 2 },
    links: { szz: 2, revert: 0, hotfix: 0 },
    blamedFiles: 2,
    szzSkippedFiles: 0,
    szzFailedFixes: 0,
    issueLookups: 0,
    issueError: null,
  },
  timings: { logMs: 1, parentsMs: 1, classifyMs: 1, szzMs: 1, totalMs: 4 },
};

function setup(files: Record<string, string> = {}) {
  const written: Record<string, string> = {};
  const issueSources: string[] = [];
  const deps: HistoryDeps = {
    mineRepo: (o) => {
      if (o.issues) void o.issues.issue(1);
      return Promise.resolve(mined);
    },
    historyCommit,
    historyView,
    sampleLinks,
    auditCsv,
    scoreAudit,
    issueSource: (owner, repo) => {
      issueSources.push(`${owner}/${repo}`);
      return {
        pullsOf: () => Promise.resolve([]),
        linkedIssues: () => Promise.resolve([]),
        issue: () => Promise.resolve(null),
      };
    },
    readFile: (p) =>
      p in files ? Promise.resolve(files[p]!) : Promise.reject(new Error(`ENOENT ${p}`)),
    writeFile: (p, d) => {
      written[p] = d;
      return Promise.resolve();
    },
  };
  const run = async (args: string[]) => {
    const out: string[] = [];
    const err: string[] = [];
    const program = new Command('ahal').exitOverride();
    addHistoryCommands(
      program,
      {
        out: (l) => out.push(l),
        err: (l) => err.push(l),
        exit: (code) => {
          throw new Exit(code);
        },
      },
      () => Promise.resolve(deps),
      1,
    );
    const code = await program.parseAsync(['node', 'ahal', 'history', ...args]).then(
      () => 0,
      (e: unknown) => (e instanceof Exit ? e.code : 99),
    );
    return { out, err, code };
  };
  return { run, written, issueSources };
}

describe('ahal history', () => {
  it('backfill prints stats and writes derived facts only', async () => {
    const { run, written, issueSources } = setup();
    const r = await run(['backfill', '--repo', '/r', '--out', 'm.json', '--github', 'acme/shop']);
    expect(r.code).toBe(0);
    expect(r.out[0]).toMatch(/^mined 4 commits up to 000000000000: excluded/);
    expect(r.err[0]).toMatch(/^timings: log 1 ms/);
    expect(issueSources).toEqual(['acme/shop']);
    const file = JSON.parse(written['m.json']!) as MinedFile;
    expect(file).toMatchObject({ format: MINED_FORMAT, head: sha(4) });
    expect(file.commits[0]).toEqual({
      sha: sha(1),
      seq: 0,
      committedAt: T0 + 100,
      prNumber: 1,
      counted: ['a.ts', 'b.ts'],
      renames: [],
    });
    expect(written['m.json']).not.toContain('example.invalid'); // no author emails
  });

  it('backfill --json and argument errors', async () => {
    const { run } = setup();
    const json = await run(['backfill', '--repo', '/r', '--json']);
    expect(JSON.parse(json.out[0]!)).toMatchObject({ head: sha(4), stats: { commits: 4 } });
    expect(await run(['backfill', '--repo', '/r', '--github', 'nope'])).toMatchObject({
      code: 1,
      err: ['error: --github must be owner/repo'],
    });
    expect((await run(['backfill', '--repo', '/r', '--concurrency', '0'])).code).toBe(1);
  });

  it('view reads at a cutoff and never sees later commits or links', async () => {
    const { run, written } = setup();
    await run(['backfill', '--repo', '/r', '--out', 'm.json']);
    const { run: read } = setup({ 'm.json': written['m.json']! });
    const r = await read(['view', '--in', 'm.json', '--as-of', sha(3), '--file', 'a.ts']);
    expect(r.code).toBe(0);
    const view = JSON.parse(r.out[0]!) as { commitCount: number; links: BugLink[] };
    expect(view.commitCount).toBe(2);
    expect(view.links.map((l) => l.fixSha)).toEqual([sha(2)]);
    expect((await read(['view', '--in', 'm.json', '--as-of', sha(9)])).code).toBe(1);
    const timed = await read([
      'view',
      '--in',
      'm.json',
      '--as-of',
      sha(9),
      '--as-of-time',
      String(T0 + 1000),
    ]);
    expect(JSON.parse(timed.out[0]!)).toMatchObject({ commitCount: 4 });
    const { run: bad } = setup({ 'x.json': '{"format":"other"}' });
    expect(await bad(['view', '--in', 'x.json', '--as-of', sha(1)])).toMatchObject({
      code: 1,
      err: ['error: x.json is not a mined history file'],
    });
  });

  it('audit export writes the sample, audit score reports agreement', async () => {
    const { run, written } = setup();
    await run(['backfill', '--repo', '/r', '--out', 'm.json']);
    const { run: audit, written: out } = setup({ 'm.json': written['m.json']! });
    const r = await audit([
      'audit',
      'export',
      '--in',
      'm.json',
      '--out',
      'a.csv',
      '--repo-url',
      'https://github.com/acme/shop',
    ]);
    expect(r.out[0]).toMatch(/^wrote 2 links to a.csv/);
    expect(out['a.csv']).toContain('https://github.com/acme/shop/commit/');
    expect(
      (
        await audit([
          'audit',
          'export',
          '--in',
          'm.json',
          '--out',
          'a.csv',
          '--repo-url',
          'ftp://x',
        ])
      ).code,
    ).toBe(1);

    const { run: score } = setup({ 'a.csv': out['a.csv']! });
    const s = await score(['audit', 'score', '--in', 'a.csv']);
    expect(JSON.parse(s.out[0]!)).toMatchObject({
      rows: 2,
      labelled: 0,
      status: 'pending_human_audit',
    });
  });
});
