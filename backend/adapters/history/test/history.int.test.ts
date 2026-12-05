// Integration: scripted real git repositories + Postgres. Covers the miner end to end (filters, co-change, reverts,
// hotfixes, SZZ through a merge), storage, incremental mining, branch rewrites, and the leakage test: every read at
// `asOf = B` is identical whether or not commits after B exist (including later fixes that blame commits before B and
// a bug label applied after B).
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  createDb,
  createTenantSchema,
  migrate,
  upsertRepo,
  withTenant,
  type DbClient,
} from '@ahal/db';

import {
  historyAt,
  loadHistoryState,
  mineRepo,
  runMineJob,
  type IssueFact,
  type IssueSource,
} from '../src/index.js';

const DAY = 86_400;
const T0 = 1_700_000_000;
const REPO = { id: 'repo_1', fullName: 'acme/shop', defaultBranch: 'main' };

type Who = { name: string; email: string };
const DEV: Who = { name: 'Dev', email: 'Dev@Example.invalid' };
const BOT: Who = {
  name: 'dependabot[bot]',
  email: '49699333+dependabot[bot]@users.noreply.github.com',
};

class Repo {
  constructor(readonly dir: string) {}
  git(args: string[], at?: number, who: Who = DEV): string {
    const date = at === undefined ? undefined : `@${at} +0000`;
    return execFileSync('git', args, {
      cwd: this.dir,
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH,
        HOME: this.dir,
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_AUTHOR_NAME: who.name,
        GIT_AUTHOR_EMAIL: who.email,
        GIT_COMMITTER_NAME: who.name,
        GIT_COMMITTER_EMAIL: who.email,
        ...(date ? { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } : {}),
      },
    }).trim();
  }
  write(files: Record<string, string>) {
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(this.dir, path)), { recursive: true });
      writeFileSync(join(this.dir, path), text);
    }
  }
  commit(message: string, at: number, files: Record<string, string>, who: Who = DEV): string {
    this.write(files);
    this.git(['add', '-A']);
    this.git(['commit', '--quiet', '--no-verify', '-m', message], at, who);
    return this.git(['rev-parse', 'HEAD']);
  }
}

const lines = (...xs: string[]) => `${xs.join('\n')}\n`;
const A1 = lines(
  'export function price(n: number) {',
  '  const base = n * 2;',
  '  return base;',
  '}',
);
const B1 = lines('export function tax(n: number) {', '  return n * 0.2;', '}');

interface Built {
  repo: Repo;
  sha: Record<string, string>;
}

/** The history up to base B (shared by R and R'). */
function buildBase(dir: string): Built {
  mkdirSync(dir, { recursive: true });
  const r = new Repo(dir);
  r.git(['init', '--quiet', '-b', 'main']);
  const sha: Record<string, string> = {};
  sha.init = r.commit('feat: init (#1)', T0, {
    'src/a.ts': A1,
    'src/b.ts': B1,
    'package-lock.json': '{}\n',
  });
  // a.ts and b.ts change together three times (co-change), lockfile churn is ignored.
  for (let i = 2; i <= 4; i++)
    sha[`co${i}`] = r.commit(`feat: step ${i} (#${i})`, T0 + i * DAY, {
      'src/a.ts': A1.replace('n * 2', `n * ${i + 1}`),
      'src/b.ts': B1.replace('0.2', `0.${i + 1}`),
      'package-lock.json': `{"v":${i}}\n`,
    });
  sha.bot = r.commit(
    'chore(deps): bump x',
    T0 + 5 * DAY,
    { 'src/a.ts': A1.replace('n * 2', 'n * 6') },
    BOT,
  );
  sha.ws = r.commit('style: spacing (#6)', T0 + 6 * DAY, {
    'src/b.ts': B1.replace('0.2', '0.5').replace('return n', 'return   n'),
  });
  const mass: Record<string, string> = {};
  for (let i = 0; i < 51; i++) mass[`gen/f${i}.ts`] = `export const v${i} = ${i};\n`;
  sha.mass = r.commit('feat: generate (#7)', T0 + 7 * DAY, mass);

  // A feature branch introduces a bug in a.ts; merged with a merge commit (PR #8).
  r.git(['checkout', '--quiet', '-b', 'feature']);
  sha.bug = r.commit('feat: discount', T0 + 8 * DAY, {
    'src/a.ts': lines(
      'export function price(n: number) {',
      '  const base = n * 4 - 1;',
      '  return base;',
      '}',
    ),
  });
  r.git(['checkout', '--quiet', 'main']);
  r.git(
    ['merge', '--quiet', '--no-ff', 'feature', '-m', 'Merge pull request #8 from acme/feature'],
    T0 + 9 * DAY,
  );
  sha.merge = r.git(['rev-parse', 'HEAD']);

  // Fix of the bug (SZZ → the merge), referencing issue #20 (labelled bug before B).
  sha.fix = r.commit('fix: price off by one, fixes #20 (#9)', T0 + 10 * DAY, {
    'src/a.ts': lines(
      'export function price(n: number) {',
      '  const base = n * 4;',
      '  return base;',
      '}',
    ),
  });

  // A risky change and its revert.
  sha.risky = r.commit('feat: risky (#10)', T0 + 11 * DAY, { 'src/c.ts': 'export const c = 1;\n' });
  r.git(['revert', '--no-edit', sha.risky], T0 + 12 * DAY);
  sha.revert = r.git(['rev-parse', 'HEAD']);

  // Fix referencing #21 whose bug label is applied only after B (must not be visible at B).
  sha.lateLabel = r.commit('fix: tax rounding, fixes #21 (#11)', T0 + 13 * DAY, {
    'src/b.ts': B1.replace('0.2', '0.25'),
  });
  sha.B = r.commit('docs: notes (#12)', T0 + 14 * DAY, { 'README.md': 'notes\n' });
  return { repo: r, sha };
}

/** R' = R plus commits after B, including a fix that blames a commit before B. */
function extend(r: Repo, sha: Record<string, string>) {
  sha.later = r.commit('feat: more a and b (#13)', T0 + 20 * DAY, {
    'src/a.ts': A1.replace('n * 2', 'n * 9'),
    'src/b.ts': B1.replace('0.2', '0.9'),
  });
  sha.laterFix = r.commit('fix: tax broken (#14)', T0 + 21 * DAY, {
    'src/b.ts': B1.replace('0.2', '0.91'),
  });
}

const ISSUES: Record<number, IssueFact> = {
  20: { number: 20, createdAt: T0 + 9 * DAY + 100, isBug: true, bugLabeledAt: T0 + 9 * DAY + 200 },
  21: { number: 21, createdAt: T0 + 12 * DAY, isBug: true, bugLabeledAt: T0 + 30 * DAY },
};
const fakeIssues = (): IssueSource => ({
  pullsOf: () => Promise.resolve([]),
  linkedIssues: () => Promise.resolve([]),
  issue: (n) => Promise.resolve(ISSUES[n] ?? null),
});

describe('history mining (git + Postgres)', () => {
  let container: StartedPostgreSqlContainer;
  let db: DbClient;
  let root: string;
  let base: Built;
  let ext: Built;

  const tenant = async (id: string) => {
    await createTenantSchema(db, id);
    await withTenant(db, id, (tx) => upsertRepo(tx, REPO));
  };

  beforeAll(async () => {
    container = await new PostgreSqlContainer('postgres:16-alpine').start();
    db = createDb(container.getConnectionUri(), { max: 4 });
    await migrate(db);
    root = mkdtempSync(join(tmpdir(), 'ahal-history-'));
    base = buildBase(join(root, 'r'));
    // R' starts as an exact copy of R (same SHAs), then grows.
    execFileSync('git', ['clone', '--quiet', base.repo.dir, join(root, 'r2')]);
    ext = { repo: new Repo(join(root, 'r2')), sha: { ...base.sha } };
    extend(ext.repo, ext.sha);
  }, 180_000);

  afterAll(async () => {
    await db?.pool.end();
    await container?.stop();
    if (root) rmSync(root, { recursive: true, force: true });
  });

  it('mines filters, co-change, reverts, hotfixes and SZZ from a real repository', async () => {
    const { sha } = base;
    const r = await mineRepo({ repo: base.repo.dir, head: sha.B!, issues: fakeIssues() });
    const by = new Map(r.commits.map((c) => [c.sha, c]));
    expect(by.get(sha.bot!)?.excludedReason).toBe('bot');
    expect(by.get(sha.ws!)?.excludedReason).toBe('whitespace_only');
    expect(by.get(sha.mass!)?.excludedReason).toBe('mass');
    expect(by.get(sha.init!)?.counted).toEqual(['src/a.ts', 'src/b.ts']); // lockfile excluded
    // First-parent: the feature-branch commit is not on the mined line; the merge is, with PR #8.
    expect(by.has(sha.bug!)).toBe(false);
    expect(by.get(sha.merge!)?.flags.prNumber).toBe(8);
    expect(by.get(sha.merge!)?.counted).toEqual(['src/a.ts']);
    expect(r.commits.map((c) => c.seq)).toEqual(r.commits.map((_, i) => i));

    expect(r.fixes.get(sha.fix!)?.tier).toBe('referenced_issue');
    expect(r.fixes.get(sha.lateLabel!)).toMatchObject({
      tier: 'referenced_issue',
      labelKnownAt: T0 + 30 * DAY,
    });

    const link = (fix: string, method: string) =>
      r.links.filter((l) => l.fixSha === fix && l.method === method).map((l) => l.inducingSha);
    // SZZ: the removed line was written on the feature branch → reported at its merge.
    expect(link(sha.fix!, 'szz')).toEqual([sha.merge]);
    expect(link(sha.revert!, 'revert')).toEqual([sha.risky]);
    // Hotfix: the fix touches a.ts, last changed by PR #8 one day earlier.
    expect(link(sha.fix!, 'hotfix')).toEqual([sha.merge]);
    expect(r.stats.issueError).toBeNull();
  });

  it('leakage: every read at B is identical with or without later commits', async () => {
    await tenant('inst_01JD8Y3A1B2R');
    await tenant('inst_01JD8Y3A1B2S');
    const asOfTime = T0 + 14 * DAY;
    await runMineJob({
      db,
      installationId: 'inst_01JD8Y3A1B2R',
      repoId: REPO.id,
      repoPath: base.repo.dir,
      head: base.sha.B!,
      mode: 'full',
      issues: fakeIssues(),
    });
    await runMineJob({
      db,
      installationId: 'inst_01JD8Y3A1B2S',
      repoId: REPO.id,
      repoPath: ext.repo.dir,
      head: 'HEAD',
      mode: 'full',
      issues: fakeIssues(),
    });

    const changed = ['src/a.ts', 'src/b.ts', 'src/c.ts'];
    const read = (inst: string) =>
      withTenant(db, inst, (tx) =>
        historyAt(tx, REPO.id, { sha: base.sha.B!, timestamp: asOfTime }, changed),
      );
    const [atR, atR2] = [await read('inst_01JD8Y3A1B2R'), await read('inst_01JD8Y3A1B2S')];
    expect(JSON.stringify(atR2)).toBe(JSON.stringify(atR));

    // The later data exists in R' — it is the cutoff that hides it.
    const later = await withTenant(db, 'inst_01JD8Y3A1B2S', (tx) =>
      tx.query<{ n: number }>('SELECT count(*)::integer AS n FROM bug_links WHERE fix_sha = $1', [
        ext.sha.laterFix,
      ]),
    );
    expect(later.rows[0]!.n).toBeGreaterThan(0);
    // The fix whose bug label came after B is not usable at B (in either tenant)…
    expect(atR.links.some((l) => l.fixSha === base.sha.lateLabel)).toBe(false);
    // …but is once the label exists.
    const afterLabel = await withTenant(db, 'inst_01JD8Y3A1B2S', (tx) =>
      historyAt(tx, REPO.id, { sha: ext.sha.laterFix!, timestamp: T0 + 31 * DAY }, changed),
    );
    expect(afterLabel.links.some((l) => l.fixSha === base.sha.lateLabel)).toBe(true);

    expect(atR.pairs).toContainEqual(
      expect.objectContaining({ from: 'src/a.ts', to: 'src/b.ts', support: 4 }),
    );
    expect(atR.files.find((f) => f.file === 'src/a.ts')).toMatchObject({ bugInducing: 1 });
    expect(atR.commitCount).toBe(12);
    // A cutoff before the fix: its links are invisible.
    const early = await withTenant(db, 'inst_01JD8Y3A1B2R', (tx) =>
      historyAt(tx, REPO.id, { sha: base.sha.fix!, timestamp: T0 + 10 * DAY }, changed),
    );
    expect(early.links.some((l) => l.fixSha === base.sha.fix)).toBe(false);
    expect(early.commitCount).toBe(8);
  });

  it('incremental mining equals a full mine, and a rewritten branch triggers a full re-mine', async () => {
    await tenant('inst_01JD8Y3A1B2T');
    await runMineJob({
      db,
      installationId: 'inst_01JD8Y3A1B2T',
      repoId: REPO.id,
      repoPath: base.repo.dir,
      head: base.sha.B!,
      mode: 'incremental',
      issues: fakeIssues(),
    });
    const inc = await runMineJob({
      db,
      installationId: 'inst_01JD8Y3A1B2T',
      repoId: REPO.id,
      repoPath: ext.repo.dir,
      head: 'HEAD',
      mode: 'incremental',
      issues: fakeIssues(),
    });
    expect(inc).toMatchObject({ mode: 'incremental', rewritten: false });
    expect(inc.result.commits).toHaveLength(2);

    const dump = (inst: string) =>
      withTenant(db, inst, async (tx) => ({
        commits: (
          await tx.query(
            'SELECT sha, seq, parent_shas, author_hash, is_bot, is_mass, excluded_reason, pr_number, is_revert, reverts_sha, fix_tier, committed_at FROM commits ORDER BY seq',
          )
        ).rows,
        files: (await tx.query('SELECT * FROM commit_files ORDER BY sha, path')).rows,
        links: (await tx.query('SELECT * FROM bug_links ORDER BY fix_sha, inducing_sha, method'))
          .rows,
        pairs: (await tx.query('SELECT * FROM cochange_pairs ORDER BY file_a, file_b')).rows,
        state: await loadHistoryState(tx, REPO.id),
      }));
    expect(await dump('inst_01JD8Y3A1B2T')).toEqual(await dump('inst_01JD8Y3A1B2S'));

    // No email stored: only its hash.
    const authors = await withTenant(db, 'inst_01JD8Y3A1B2T', (tx) =>
      tx.query<{ author_hash: string }>('SELECT DISTINCT author_hash FROM commits'),
    );
    for (const { author_hash } of authors.rows) expect(author_hash).toMatch(/^[0-9a-f]{64}$/);

    // Rewrite main in R' (drop the last commit, add another): the stored head is no longer on the line.
    ext.repo.git(['reset', '--quiet', '--hard', 'HEAD~1']);
    ext.repo.commit('feat: rewritten (#15)', T0 + 22 * DAY, {
      'src/d.ts': 'export const d = 1;\n',
    });
    const again = await runMineJob({
      db,
      installationId: 'inst_01JD8Y3A1B2T',
      repoId: REPO.id,
      repoPath: ext.repo.dir,
      head: 'HEAD',
      mode: 'incremental',
      issues: fakeIssues(),
    });
    expect(again).toMatchObject({ mode: 'full', rewritten: true });
    const state = await withTenant(db, 'inst_01JD8Y3A1B2T', (tx) => loadHistoryState(tx, REPO.id));
    expect(state?.headSha).toBe(ext.repo.git(['rev-parse', 'HEAD']));
    const stale = await withTenant(db, 'inst_01JD8Y3A1B2T', (tx) =>
      tx.query('SELECT 1 FROM commits WHERE sha = $1 AND seq IS NOT NULL', [ext.sha.laterFix]),
    );
    expect(stale.rowCount).toBe(0);
    const status = await withTenant(db, 'inst_01JD8Y3A1B2T', (tx) =>
      tx.query<{ s: string }>('SELECT backfill_status AS s FROM repos'),
    );
    expect(status.rows[0]!.s).toBe('done');
  });

  it('maps inducing commits without a PR number to their PR through GitHub (SZZ step 4)', async () => {
    const dir = join(root, 'pr-lookup');
    mkdirSync(dir, { recursive: true });
    const r = new Repo(dir);
    r.git(['init', '--quiet', '-b', 'main']);
    r.commit('chore: init (#1)', T0 - DAY, { 'README.md': 'x\n' }); // the root commit is a blame boundary
    const direct = r.commit('feat: add rate', T0, {
      'src/r.ts': lines('export const rate = 1;', 'export const x = 2;'),
    });
    r.commit('fix: wrong rate (#3)', T0 + DAY, {
      'src/r.ts': lines('export const rate = 2;', 'export const x = 2;'),
    });
    const asked: string[] = [];
    const source: IssueSource = {
      ...fakeIssues(),
      pullsOf: (s) => {
        asked.push(s);
        return Promise.resolve(s === direct ? [77] : []);
      },
    };
    const mined = await mineRepo({ repo: dir, head: 'HEAD', issues: source });
    expect(mined.links.filter((l) => l.method === 'szz').map((l) => l.inducingSha)).toEqual([
      direct,
    ]);
    expect(mined.commits.find((c) => c.sha === direct)?.flags.prNumber).toBe(77);
    expect(asked).toEqual([direct]); // the fix already names its PR; only the inducing commit is looked up
  });

  it('falls back to message tiers when GitHub fails', async () => {
    const failing: IssueSource = {
      ...fakeIssues(),
      issue: () => Promise.reject(new Error('GitHub 403 rate limited')),
    };
    const r = await mineRepo({ repo: base.repo.dir, head: base.sha.B!, issues: failing });
    expect(r.stats.issueError).toBe('GitHub 403 rate limited');
    expect(r.fixes.get(base.sha.fix!)?.tier).toBe('keyword');
  });
});
