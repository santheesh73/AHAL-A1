// Leakage test of the backtest (B5 acceptance criterion 1), with real git, the real miner and the real indexer:
// replay PR C at base B, then add the future (a fix that SZZ-blames C, co-change commits, a commit whose clock is
// skewed to before B), re-mine and replay again. Every method's ranking and the B4 inputHash are byte-identical;
// only the labels change, which shows the future really was in the mined data.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { labelsFor, type MinedData } from '@ahal/bench';
import { historyCommit, mineRepo } from '@ahal/history';
import { analyzeRepo } from '@ahal/indexer';

import { replayPr, type Replay } from '../src/backtest.js';

const DAY = 86_400;
const T0 = 1_700_000_000;
const lines = (...xs: string[]) => `${xs.join('\n')}\n`;

class Repo {
  constructor(readonly dir: string) {}
  git(args: string[], at?: number): string {
    const date = at === undefined ? undefined : `@${at} +0000`;
    return execFileSync('git', args, {
      cwd: this.dir,
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH,
        HOME: this.dir,
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_AUTHOR_NAME: 'Dev',
        GIT_AUTHOR_EMAIL: 'dev@example.invalid',
        GIT_COMMITTER_NAME: 'Dev',
        GIT_COMMITTER_EMAIL: 'dev@example.invalid',
        ...(date ? { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } : {}),
      },
    }).trim();
  }
  commit(message: string, at: number, files: Record<string, string>): string {
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(this.dir, path)), { recursive: true });
      writeFileSync(join(this.dir, path), text);
    }
    this.git(['add', '-A']);
    this.git(['commit', '--quiet', '--no-verify', '-m', message], at);
    return this.git(['rev-parse', 'HEAD']);
  }
}

const price = (factor: number, extra = '') =>
  lines(
    'export function price(n: number) {',
    `  const base = n * ${factor};${extra}`,
    '  return base;',
    '}',
  );
const tax = (rate: number) =>
  lines('export function tax(n: number) {', `  return n * ${rate};`, '}');

async function mine(repo: Repo): Promise<MinedData> {
  const head = repo.git(['rev-parse', 'HEAD']);
  const result = await mineRepo({ repo: repo.dir, head });
  return { head, commits: result.commits.map(historyCommit), links: result.links };
}

describe('backtest leakage (real git, miner and indexer)', () => {
  let dir: string;
  let repo: Repo;
  let C: string;

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'ahal-bt-leak-'));
    repo = new Repo(dir);
    repo.git(['init', '--quiet', '--initial-branch=main']);
    repo.commit('init', T0, {
      'package.json': '{"name":"shop","private":true}\n',
      'src/price.ts': price(2),
      'src/tax.ts': tax(0.2),
      'src/cart.ts': lines(
        "import { price } from './price';",
        'export const total = (n: number) => price(n) + 1;',
      ),
      'test/price.test.ts': lines(
        "import { price } from '../src/price';",
        'export const t = () => price(1);',
      ),
    });
    // Past co-change: price.ts with tax.ts.
    repo.commit('feat: currency', T0 + DAY, {
      'src/price.ts': price(2, ' // eur'),
      'src/tax.ts': tax(0.21),
    });
    repo.commit('feat: rounding', T0 + 2 * DAY, {
      'src/price.ts': price(2, ' // round'),
      'src/tax.ts': tax(0.19),
    });
    repo.commit('chore: cart', T0 + 3 * DAY, {
      'src/cart.ts': lines(
        "import { price } from './price';",
        'export const total = (n: number) => price(n) + 2;',
      ),
    });
    C = repo.commit('feat: double price (#7)', T0 + 4 * DAY, {
      'src/price.ts': price(3, ' // round'),
    });
  });

  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('predictions at base B ignore everything after it; labels see the future', async () => {
    const options = { clone: dir, repoFullName: 'acme/shop', scip: false, install: false };
    const replay = async (mined: MinedData) => {
      const c = mined.commits.find((x) => x.sha === C)!;
      const base = mined.commits.find((x) => x.seq === c.seq - 1)!;
      const pr = {
        sha: C,
        seq: c.seq,
        committedAt: c.committedAt,
        baseSha: base.sha,
        baseCommittedAt: base.committedAt,
        prNumber: c.prNumber,
      };
      return {
        replay: await replayPr(analyzeRepo, mined, pr, options),
        labels: labelsFor(mined, pr),
      };
    };
    const strip = (r: Replay) => ({
      changed: r.changed,
      rankings: r.rankings,
      inputHash: r.inputHash,
      tests: r.selectedTests,
    });

    const before = await replay(await mine(repo));
    expect(before.labels.all).toEqual([]);
    expect(before.replay.rankings.cochange.slice(0, 2)).toEqual(['src/price.ts', 'src/tax.ts']);

    // The future: a fix blaming C's line, new co-changes, and a commit whose clock claims it predates B.
    repo.commit('fix: price must not double (#9)', T0 + 6 * DAY, {
      'src/price.ts': price(2, ' // round'),
      'src/discount.ts': lines('export const discount = 0;'),
    });
    repo.commit('feat: cart and price', T0 + 7 * DAY, {
      'src/price.ts': price(2, ' // v2'),
      'src/cart.ts': lines(
        "import { price } from './price';",
        'export const total = (n: number) => price(n) + 3;',
      ),
    });
    repo.commit('feat: skewed clock', T0 + 2 * DAY + 60, {
      'src/price.ts': price(2, ' // v3'),
      'src/discount.ts': lines('export const discount = 1;'),
    });

    const after = await replay(await mine(repo));
    expect(after.labels.t2).toEqual(['src/discount.ts', 'src/price.ts']);
    expect(strip(after.replay)).toEqual(strip(before.replay));
    expect(JSON.stringify(after.replay.rankings)).toBe(JSON.stringify(before.replay.rankings));
    expect(after.replay.inputHash).toBe(before.replay.inputHash);
  });
});
