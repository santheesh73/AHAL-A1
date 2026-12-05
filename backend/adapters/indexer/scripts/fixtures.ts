// `pnpm fixtures:update` — regenerates backend/core/fixtures/<case>/expected.json (impact, B2) and
// expected-report.json (risk, tests, ranking, B4) from the engine.
// `pnpm --filter @ahal/indexer fixtures` (no flag) only checks and exits 1 on any difference.
// Every update needs a reason in the commit message (golden fixtures are the engine's contract).
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { fixtureCases, renderFixture } from '@ahal/core-impact';
import { createParser } from '@ahal/core-parser';
import { renderReportFixture } from '@ahal/core-risk';

import { loadGrammarBytes } from '../src/files.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../../core/fixtures');

async function readTree(dir: string, prefix = '', out: Record<string, string> = {}) {
  for (const entry of await readdir(join(dir, prefix), { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) await readTree(dir, rel, out);
    else if (entry.isFile() && prefix !== '') out[rel] = await readFile(join(dir, rel), 'utf8');
  }
  return out;
}

const update = process.argv.includes('--update');
const parser = await createParser(await loadGrammarBytes());
const tree = await readTree(root);
const cases = fixtureCases(tree);
let stale = 0;
for (const c of cases) {
  const outputs = [
    ['expected.json', renderFixture(c, parser), c.expected],
    [
      'expected-report.json',
      renderReportFixture(c, parser),
      tree[`${c.name}/expected-report.json`] ?? null,
    ],
  ] as const;
  for (const [file, rendered, current] of outputs) {
    if (rendered === current) continue;
    stale += 1;
    if (update) {
      await writeFile(join(root, c.name, file), rendered);
      console.log(`updated ${c.name}/${file}`);
    } else console.error(`differs: ${c.name}/${file}`);
  }
}
if (!update && stale > 0) {
  console.error(
    `${stale} fixture(s) differ; run pnpm fixtures:update and explain why in the commit`,
  );
  process.exit(1);
}
console.log(
  update
    ? `${stale} file(s) updated across ${cases.length} cases`
    : `${cases.length} fixtures match`,
);
