// Golden fixtures (backend/core/fixtures/<case>/{repo/, diff.patch, fixture.json?, expected.json}).
// Pure over a `path → text` map so the same code runs in unit tests (trees injected by the test runner) and in
// the `fixtures:update` script (trees read by the adapter).
import { canonicalJson } from '@ahal/core-graph';
import type { SourceFile, TsParser } from '@ahal/core-parser';

import { analyzeSources, type ResolutionConfig } from './analyze.js';
import { applyUnifiedPatch } from './patch.js';

export interface FixtureCase {
  name: string;
  /** Base tree: `repo/` with the prefix removed. */
  repo: Record<string, string>;
  diff: string;
  config: ResolutionConfig;
  /** Committed expected output, if present. */
  expected: string | null;
}

/** Groups a flat `<case>/<path>` map into cases, sorted by name. */
export function fixtureCases(tree: Readonly<Record<string, string>>): FixtureCase[] {
  const names = [...new Set(Object.keys(tree).map((p) => p.split('/')[0]!))]
    .filter((n) => `${n}/diff.patch` in tree)
    .sort();
  return names.map((name) => {
    const repo: Record<string, string> = {};
    for (const [path, text] of Object.entries(tree))
      if (path.startsWith(`${name}/repo/`)) repo[path.slice(`${name}/repo/`.length)] = text;
    const config = tree[`${name}/fixture.json`];
    return {
      name,
      repo,
      diff: tree[`${name}/diff.patch`]!,
      config: config ? (JSON.parse(config) as ResolutionConfig) : {},
      expected: tree[`${name}/expected.json`] ?? null,
    };
  });
}

const toFiles = (tree: Readonly<Record<string, string>>): SourceFile[] =>
  Object.entries(tree)
    .map(([path, text]) => ({ path, text }))
    .sort((a, b) => (a.path < b.path ? -1 : 1));

/** Runs the engine over a fixture and renders `expected.json`: sorted keys, two-space indent, final newline. */
export function renderFixture(c: FixtureCase, parser: TsParser): string {
  const head = applyUnifiedPatch(c.repo, c.diff);
  const { result } = analyzeSources({
    base: toFiles(c.repo),
    head: toFiles(head),
    diff: c.diff,
    parser,
    resolution: c.config,
  });
  return `${JSON.stringify(JSON.parse(canonicalJson(result)), null, 2)}\n`;
}
