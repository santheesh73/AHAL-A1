// B11 end to end, locally: the coverage-recorder and select-tests Actions run through their real entry points
// (actions/*/index.js → committed dist/) against the real API (S05/S06) and workers, with a fake GitHub, a fake
// GitHub Actions OIDC issuer and a Vitest sample repository. The changed code is reached by a test only at runtime
// (a registry filled by a dynamic import): static analysis cannot see it, uploaded coverage can.
import { execFile, execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { actionsClaims, startFakeOidcIssuer, type FakeOidcIssuer } from '@ahal/api/testing';
import { BacktestSchema, pullRequestIdOf, type TestSelection } from '@ahal/contracts';
import { withTenant } from '@ahal/db';
import { insertBacktest, mockBody } from '@ahal/db/mock-world';

import {
  git,
  pullRequestPayload,
  startHarness,
  updatedAt,
  type Harness,
  type HarnessRepo,
} from './e2e/harness.js';

const PR = 21;
const WAIT = 90_000;
const HERE = import.meta.dirname;
const ACTIONS = join(HERE, '../../../../actions');
const VITEST = join(HERE, '../node_modules/vitest/vitest.mjs');
// Inside the worker package, so the sample's Vitest finds @vitest/coverage-v8 in this package's node_modules.
const TMP = join(HERE, '../.tmp');

function commitAll(work: string, message: string, at: number): string {
  git(work, 'add', '-A');
  const date = `${at} +0000`;
  execFileSync('git', ['-c', 'commit.gpgsign=false', 'commit', '--quiet', '-m', message], {
    cwd: work,
    env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return git(work, 'rev-parse', 'HEAD');
}

/** A Vitest repository: `test/discount.test.ts` reaches `src/plugins/discount.ts` only through the registry. */
function makeRepo(root: string) {
  const work = join(root, 'work');
  const write = (f: string, s: string) => {
    mkdirSync(join(work, f, '..'), { recursive: true });
    writeFileSync(join(work, f), s);
  };
  mkdirSync(work, { recursive: true });
  git(work, 'init', '--quiet', '--initial-branch=main');
  git(work, 'config', 'user.email', 'e2e@example.test');
  git(work, 'config', 'user.name', 'E2E');
  write(
    'package.json',
    JSON.stringify({
      name: 'shop',
      type: 'module',
      scripts: { test: 'vitest run' },
      devDependencies: { vitest: '5.1.2' },
    }),
  );
  write('tsconfig.json', JSON.stringify({ compilerOptions: { strict: true } }));
  write(
    'src/registry.ts',
    'const handlers = new Map<string, (p: number) => number>();\n' +
      'export function register(name: string, f: (p: number) => number) {\n  handlers.set(name, f);\n}\n' +
      'export function apply(name: string, p: number) {\n  return handlers.get(name)!(p);\n}\n',
  );
  const discount = (factor: string) =>
    `import { register } from '../registry';\n\nregister('discount', (p: number) => {\n  return p * ${factor};\n});\n`;
  write('src/plugins/discount.ts', discount('0.9'));
  write('src/price.ts', 'export function price(n: number) {\n  return n + 1;\n}\n');
  write(
    'test/discount.test.ts',
    "import { expect, it } from 'vitest';\nimport { apply } from '../src/registry';\n\n" +
      "it('discounts', async () => {\n  const plugin = 'discount';\n  await import(`../src/plugins/${plugin}`);\n" +
      "  expect(apply('discount', 100)).toBeLessThan(100);\n});\n",
  );
  write(
    'test/price.test.ts',
    "import { expect, it } from 'vitest';\nimport { price } from '../src/price';\n\nit('prices', () => {\n  expect(price(1)).toBe(2);\n});\n",
  );
  let t = 1_765_000_000;
  const base = commitAll(work, 'initial', t);
  git(work, 'checkout', '--quiet', '-b', 'feature');
  write('src/plugins/discount.ts', discount('0.8'));
  const head1 = commitAll(work, 'feat: bigger discount', (t += 600));
  write('src/plugins/discount.ts', discount('0.7'));
  const head2 = commitAll(work, 'feat: even bigger discount', (t += 600));
  write('src/plugins/discount.ts', discount('0.6'));
  const head3 = commitAll(work, 'feat: biggest discount', (t += 600));
  // main moves on after the PR's base: coverage uploaded for it must not be used for this PR (hard rule 5).
  git(work, 'checkout', '--quiet', 'main');
  write('src/price.ts', 'export function price(n: number) {\n  return n + 2;\n}\n');
  const later = commitAll(work, 'fix: price', t + 600);
  git(work, 'checkout', '--quiet', '--detach', base);
  const upstream = join(root, 'upstream.git');
  git(root, 'clone', '--quiet', '--bare', work, upstream);
  git(upstream, 'symbolic-ref', 'HEAD', 'refs/heads/main'); // the work clone's HEAD is detached
  return { work, upstream, base, heads: [head1, head2, head3], later };
}

/** Runs an Action's real entry point the way the runner does: INPUT_* env, $GITHUB_OUTPUT file. */
/** Async: the API under test runs in this process, so a synchronous child would block its own requests. */
async function runAction(
  name: string,
  env: Record<string, string>,
): Promise<Record<string, string>> {
  const out = join(TMP, `${name}-${Date.now()}.out`);
  writeFileSync(out, '');
  await promisify(execFile)(process.execPath, [join(ACTIONS, name, 'index.js')], {
    env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', ...env, GITHUB_OUTPUT: out },
    timeout: 300_000,
    maxBuffer: 64 * 1024 * 1024,
  });
  const outputs: Record<string, string> = {};
  const lines = readFileSync(out, 'utf8').split('\n');
  for (let i = 0; i < lines.length; i++) {
    const m = /^([\w-]+)<<(\S+)$/.exec(lines[i]!);
    if (!m) continue;
    const value: string[] = [];
    while (lines[++i] !== m[2]) value.push(lines[i]!);
    outputs[m[1]!] = value.join('\n');
  }
  return outputs;
}

describe('GitHub Actions end to end (local): coverage → selection → enforced test run', () => {
  let root: string;
  let h: Harness;
  let oidc: FakeOidcIssuer;
  let repo: HarnessRepo;
  let r: ReturnType<typeof makeRepo>;
  const results: Record<string, unknown> = {};

  beforeAll(async () => {
    mkdirSync(TMP, { recursive: true });
    root = mkdtempSync(join(TMP, 'actions-e2e-'));
    r = makeRepo(root);
    repo = {
      upstream: r.upstream,
      fullName: 'acme/shop',
      githubRepoId: 5_550_021,
      defaultBranch: 'main',
    };
    oidc = await startFakeOidcIssuer();
    h = await startHarness({
      repo,
      scip: false,
      actionsOidcIssuer: oidc.issuer,
      logLevel: process.env.E2E_LOG ?? 'silent',
    });
    await h.installAndBackfill(WAIT);
  }, 240_000);

  afterAll(async () => {
    await h?.close();
    await oidc?.close();
    rmSync(TMP, { recursive: true, force: true });
    // The measured numbers, for docs/progress/B11.md.
    process.stdout.write(`B11 e2e: ${JSON.stringify(results)}\n`);
  });

  const claims = (ref: string, sha: string, repositoryId = repo.githubRepoId) =>
    actionsClaims({ repositoryId, repository: repo.fullName, ref, sha, runId: 9001 });
  const push = async (i: number, action: 'opened' | 'synchronize') => {
    const head = r.heads[i]!;
    git(r.upstream, 'update-ref', `refs/pull/${PR}/head`, head);
    expect(
      await h.deliver(
        'pull_request',
        pullRequestPayload(repo, {
          action,
          number: PR,
          headSha: head,
          baseSha: r.base,
          updatedAt: updatedAt(i),
        }),
      ),
    ).toBe(202);
    await h.gh.waitForCompletedCheck(head, WAIT);
    await h.drain('analyze-pr', WAIT);
    const { rows } = await withTenant(h.db, h.tenant, (tx) =>
      tx.query<{ tests: TestSelection; warnings: { code: string }[] }>(
        `SELECT report->'tests' AS tests, report->'meta'->'warnings' AS warnings FROM predictions
         WHERE pr_id = $1 AND head_sha = $2`,
        [pullRequestIdOf(repo.githubRepoId, PR), head],
      ),
    );
    expect(rows).toHaveLength(1);
    return rows[0]!;
  };
  const selectTests = (head: string) => {
    const event = join(TMP, `event-${Date.now()}.json`);
    writeFileSync(event, JSON.stringify({ pull_request: { number: PR, head: { sha: head } } }));
    const t = oidc.tokenRequest(claims(`refs/pull/${PR}/merge`, 'f'.repeat(40)));
    return runAction('select-tests', {
      'INPUT_API-URL': h.apiUrl,
      'INPUT_WAIT-SECONDS': '60',
      'INPUT_POLL-SECONDS': '1',
      GITHUB_EVENT_PATH: event,
      ACTIONS_ID_TOKEN_REQUEST_URL: t.url,
      ACTIONS_ID_TOKEN_REQUEST_TOKEN: t.requestToken,
    });
  };
  const upload = (token: string, body: unknown) =>
    fetch(`${h.apiUrl}/actions/coverage`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });

  it('without coverage, the registry-reached test is not selected', async () => {
    const p = await push(0, 'opened');
    const files = p.tests.selected.map((s) => s.file);
    expect(files).not.toContain('test/discount.test.ts');
    results.withoutCoverage = { selected: files, totalTestFiles: p.tests.totalTestFiles };
  });

  it('coverage-recorder (real entry point) records each test file alone and uploads to S05', async () => {
    const t = oidc.tokenRequest(claims('refs/heads/main', r.base));
    const out = await runAction('coverage-recorder', {
      'INPUT_API-URL': h.apiUrl,
      INPUT_COMMAND: `${process.execPath} ${VITEST} run`,
      GITHUB_WORKSPACE: r.work,
      GITHUB_SHA: r.base,
      ACTIONS_ID_TOKEN_REQUEST_URL: t.url,
      ACTIONS_ID_TOKEN_REQUEST_TOKEN: t.requestToken,
    });
    expect(out.status).toBe('uploaded');
    expect(Number(out.entries)).toBeGreaterThanOrEqual(3);
    expect(out['upload-id']).toMatch(/^cov_/);
    results.upload = { entries: Number(out.entries) };
  }, 300_000);

  it('the next analysis selects that test through coverage (FR-19)', async () => {
    const p = await push(1, 'synchronize');
    const discount = p.tests.selected.find((s) => s.file === 'test/discount.test.ts');
    expect(discount?.via).toBe('coverage');
    expect(p.tests.selected.map((s) => s.file)).not.toContain('test/price.test.ts');
    expect((p.warnings ?? []).map((w) => w.code)).not.toContain('coverage_stale');
    results.withCoverage = {
      selected: p.tests.selected.map((s) => `${s.file} (${s.via})`),
      command: p.tests.command,
    };
  });

  it('coverage of a commit after the base is never used (hard rule 5)', async () => {
    // A newer default-branch upload that claims price.test.ts executed the changed lines.
    const later = await upload(oidc.sign(claims('refs/heads/main', r.later)), {
      v: 1,
      sha: r.later,
      runner: 'vitest',
      entries: [
        { testFile: 'test/price.test.ts', file: 'src/plugins/discount.ts', ranges: [[1, 10]] },
      ],
    });
    expect(later.status).toBe(202);
    const p = await push(2, 'synchronize');
    const files = p.tests.selected.map((s) => s.file);
    expect(files).toContain('test/discount.test.ts'); // from the base's upload
    expect(files).not.toContain('test/price.test.ts');
  });

  it('select-tests (real entry point) runs everything until the repo enforces selection and passes its gate', async () => {
    const head = r.heads[2]!;
    const off = await selectTests(head);
    expect(off).toMatchObject({ mode: 'all', files: '', command: '' });
    expect(off.reason).toMatch(/off/);

    await h.setSettings({ enforceTestSelection: true });
    const noGate = await selectTests(head);
    expect(noGate.mode).toBe('all');
    expect(noGate.reason).toMatch(/gate not met: No completed backtest/);

    const bt = BacktestSchema.parse((mockBody('E14', 'default') as { backtest: unknown }).backtest);
    await withTenant(h.db, h.tenant, (tx) => insertBacktest(tx, h.repoId, bt)); // recall 0.96 ≥ 0.95
    const on = await selectTests(head);
    const { rows } = await withTenant(h.db, h.tenant, (tx) =>
      tx.query<{ tests: TestSelection }>(
        `SELECT report->'tests' AS tests FROM predictions WHERE pr_id = $1 AND head_sha = $2`,
        [pullRequestIdOf(repo.githubRepoId, PR), head],
      ),
    );
    const expected = [...new Set(rows[0]!.tests.selected.map((s) => s.file))].sort();
    expect(on.mode).toBe('selected');
    expect((on.files ?? '').split(' ')).toEqual(expected);
    expect(JSON.parse(on['files-json']!)).toEqual(expected);
    expect(on.command).toBe(rows[0]!.tests.command);
    expect(on.runner).toBe('vitest');
    results.enforced = { mode: on.mode, files: expected, reason: on.reason };

    // A head AHAL has not analysed: pending until the wait runs out, then everything.
    const unknown = await runAction('select-tests', {
      'INPUT_API-URL': h.apiUrl,
      'INPUT_WAIT-SECONDS': '2',
      'INPUT_POLL-SECONDS': '1',
      GITHUB_EVENT_PATH: (() => {
        const e = join(TMP, 'event-unknown.json');
        writeFileSync(
          e,
          JSON.stringify({ pull_request: { number: PR, head: { sha: 'e'.repeat(40) } } }),
        );
        return e;
      })(),
      ...(() => {
        const t = oidc.tokenRequest(claims(`refs/pull/${PR}/merge`, 'f'.repeat(40)));
        return {
          ACTIONS_ID_TOKEN_REQUEST_URL: t.url,
          ACTIONS_ID_TOKEN_REQUEST_TOKEN: t.requestToken,
        };
      })(),
    });
    expect(unknown.mode).toBe('all');
    expect(unknown.reason).toMatch(/still pending/);
  }, 120_000);

  it('refuses a wrong audience, an unknown repository, another branch and another PR’s token', async () => {
    const body = { v: 1, sha: r.base, runner: 'vitest', entries: [] };
    expect(
      (await upload(oidc.sign({ ...claims('refs/heads/main', r.base), aud: 'x' }), body)).status,
    ).toBe(401);
    expect((await upload(oidc.sign(claims('refs/heads/main', r.base, 1234)), body)).status).toBe(
      404,
    );
    expect((await upload(oidc.sign(claims('refs/heads/feature', r.base)), body)).status).toBe(409);
    const other = await fetch(`${h.apiUrl}/actions/selected-tests?pr=${PR}&sha=${r.heads[2]}`, {
      headers: {
        authorization: `Bearer ${oidc.sign(claims(`refs/pull/${PR + 1}/merge`, r.base))}`,
      },
    });
    expect(other.status).toBe(404);
    // Without an OIDC token (a fork PR), select-tests still succeeds and says run everything.
    const event = join(TMP, 'event-fork.json');
    writeFileSync(
      event,
      JSON.stringify({ pull_request: { number: PR, head: { sha: r.heads[2] } } }),
    );
    const fork = await runAction('select-tests', {
      'INPUT_API-URL': h.apiUrl,
      GITHUB_EVENT_PATH: event,
    });
    expect(fork.mode).toBe('all');
    expect(fork.reason).toMatch(/no OIDC token/);
  });
});
