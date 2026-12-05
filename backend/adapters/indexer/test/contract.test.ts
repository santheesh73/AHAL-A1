// Every golden fixture's ImpactResult must map onto contract-valid AffectedItems (Contract.md §4.2, §4.4).
// Lives here, not in core: core may import only types from @ahal/contracts (depcruise `core-contracts-types-only`).
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import {
  AffectedItemSchema,
  GraphResponseSchema,
  ItemIdSchema,
  PredictionIdSchema,
  PredictionReportSchema,
  PullRequestIdSchema,
  RepoIdSchema,
} from '@ahal/contracts';
import { fixtureCases, toAffectedItems, type ImpactResult } from '@ahal/core-impact';
import { renderFixture } from '@ahal/core-impact';
import { createParser } from '@ahal/core-parser';
import { reportOfFixture } from '@ahal/core-risk';

import {
  affectedPackageDirs,
  contractContext,
  itemIdFor,
  loadGrammarBytes,
  localPredictionIds,
  readTestConfig,
  reportContext,
  sha256Hash,
  tierOf,
} from '../src/index.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../../core/fixtures');

async function readTree(dir: string, prefix = '', out: Record<string, string> = {}) {
  for (const entry of await readdir(join(dir, prefix), { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) await readTree(dir, rel, out);
    else if (entry.isFile() && prefix !== '') out[rel] = await readFile(join(dir, rel), 'utf8');
  }
  return out;
}

describe('contract mapping', () => {
  it('item IDs are deterministic, contract-valid and distinct per symbol', () => {
    const a = itemIdFor('abc', 'src/a.ts#f');
    expect(a).toBe(itemIdFor('abc', 'src/a.ts#f'));
    expect(ItemIdSchema.safeParse(a).success).toBe(true);
    expect(itemIdFor('abc', 'src/a.ts#g')).not.toBe(a);
    expect(itemIdFor('abd', 'src/a.ts#f')).not.toBe(a);
  });

  it('blob URLs are pinned to the head SHA and escape unusual path characters', () => {
    const ctx = contractContext('acme/shop', 'deadbeef');
    expect(ctx.blobUrl('src/app/[id]/page.tsx', 7)).toBe(
      'https://github.com/acme/shop/blob/deadbeef/src/app/%5Bid%5D/page.tsx#L7',
    );
  });

  it('every golden fixture maps onto valid AffectedItems with unique IDs and ranks', async () => {
    const parser = await createParser(await loadGrammarBytes());
    const cases = fixtureCases(await readTree(root));
    expect(cases.length).toBeGreaterThanOrEqual(10);
    for (const c of cases) {
      const result = JSON.parse(renderFixture(c, parser)) as ImpactResult;
      const items = toAffectedItems(result, contractContext('acme/fixture', 'a'.repeat(40)));
      expect(items.length, c.name).toBe(result.changed.length + result.affected.length);
      for (const item of items) {
        const parsed = AffectedItemSchema.safeParse(item);
        expect(parsed.success, `${c.name}: ${item.ref.symbol}`).toBe(true);
      }
      expect(new Set(items.map((i) => i.id)).size, c.name).toBe(items.length);
      expect(
        items.map((i) => i.rank),
        c.name,
      ).toEqual(items.map((_, i) => i + 1));
    }
  });
});

describe('prediction report (B4)', () => {
  it('every golden fixture builds a contract-valid PredictionReport and GraphResponse', async () => {
    const parser = await createParser(await loadGrammarBytes());
    const cases = fixtureCases(await readTree(root));
    expect(cases.length).toBeGreaterThanOrEqual(15);
    for (const c of cases) {
      const ctx = reportContext('acme/fixture', 'a'.repeat(40));
      const { report, graph, inputHash } = reportOfFixture(c, parser, ctx);
      const r = PredictionReportSchema.safeParse(report);
      expect(r.success, `${c.name}: ${JSON.stringify(r.error?.issues)}`).toBe(true);
      const g = GraphResponseSchema.safeParse(graph);
      expect(g.success, `${c.name}: ${JSON.stringify(g.error?.issues)}`).toBe(true);
      expect(
        report.risk.terms.reduce((s, t) => s + t.contribution, 0),
        c.name,
      ).toBe(report.risk.score);
      expect(inputHash).toMatch(/^sha256:[0-9a-f]{64}$/);
      // Same inputs → identical bytes and hash, with the real sha256.
      expect(JSON.stringify(reportOfFixture(c, parser, ctx)), c.name).toBe(
        JSON.stringify({ report, graph, inputHash }),
      );
    }
  });

  it('sha256 context, local IDs and tiers', () => {
    expect(sha256Hash('abc')).toBe(
      'sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
    const ids = localPredictionIds('acme/shop', 'b'.repeat(40), 'a'.repeat(40));
    expect(PredictionIdSchema.safeParse(ids.id).success).toBe(true);
    expect(RepoIdSchema.safeParse(ids.repoId).success).toBe(true);
    expect(PullRequestIdSchema.safeParse(ids.prId).success).toBe(true);
    expect(localPredictionIds('acme/shop', 'b'.repeat(40), 'a'.repeat(40))).toEqual(ids);
    expect([tierOf(2000), tierOf(1999), tierOf(500), tierOf(499)]).toEqual([
      'full',
      'standard',
      'standard',
      'low_history',
    ]);
  });

  it('affected workspace projects: owners of changed files plus their dependents', () => {
    const packages = [
      { name: '@a/core', dir: 'packages/core' },
      { name: '@a/web', dir: 'packages/web' },
      { name: '@a/app', dir: 'apps/app' },
      { name: '@a/docs', dir: 'packages/docs' },
    ];
    const manifests = [
      { dir: 'packages/web', dependencies: ['@a/core', 'react'], scripts: {} },
      { dir: 'apps/app', dependencies: ['@a/web'], scripts: {} },
      { dir: 'packages/docs', dependencies: [], scripts: {} },
    ];
    const file = (path: string, oldPath = path) => ({
      path,
      oldPath,
      status: 'modified' as const,
      binary: false,
      similarity: null,
      added: [],
      removed: [],
      boundaries: [],
    });
    expect(affectedPackageDirs(packages, manifests, [file('packages/core/src/a.ts')])).toEqual([
      'apps/app',
      'packages/core',
      'packages/web',
    ]);
    expect(affectedPackageDirs(packages, manifests, [file('packages/docs/a.md')])).toEqual([
      'packages/docs',
    ]);
    expect(affectedPackageDirs(packages, manifests, [file('turbo.json')])).toBeNull();
    expect(
      affectedPackageDirs(packages, manifests, [file('packages/docs/a.ts', 'packages/web/a.ts')]),
    ).toEqual(['apps/app', 'packages/docs', 'packages/web']);
  });

  it('reads manifests, the package manager and turbo narrowing from a checkout', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ahal-report-'));
    try {
      await mkdir(join(dir, 'packages/core'), { recursive: true });
      await writeFile(join(dir, 'package.json'), '{"devDependencies":{"turbo":"2"}}');
      await writeFile(join(dir, 'turbo.json'), '{}');
      await writeFile(join(dir, 'yarn.lock'), '');
      await writeFile(join(dir, 'packages/core/package.json'), '{"scripts":{"test":"jest"}}');
      await writeFile(join(dir, 'packages/broken.json'), '');
      const files = ['package.json', 'packages/core/package.json', 'turbo.json', 'yarn.lock'];
      const diff = [
        {
          path: 'packages/core/src/a.ts',
          oldPath: 'packages/core/src/a.ts',
          status: 'modified' as const,
          binary: false,
          similarity: null,
          added: [],
          removed: [],
          boundaries: [],
        },
      ];
      const config = await readTestConfig(
        dir,
        files,
        [{ name: '@a/core', dir: 'packages/core' }],
        diff,
      );
      expect(config).toEqual({
        manifests: [
          { dir: '', dependencies: ['turbo'], scripts: {} },
          { dir: 'packages/core', dependencies: [], scripts: { test: 'jest' } },
        ],
        packageManager: 'yarn',
        workspace: { tool: 'turborepo', affectedDirs: ['packages/core'] },
      });
      const nx = await readTestConfig(dir, ['nx.json', 'package.json'], [], diff);
      expect(nx.workspace).toBeNull(); // the changed file is in no package: no narrowing
      expect(nx.packageManager).toBe('npm');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
