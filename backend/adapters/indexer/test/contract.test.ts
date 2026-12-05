// Every golden fixture's ImpactResult must map onto contract-valid AffectedItems (Contract.md §4.2, §4.4).
// Lives here, not in core: core may import only types from @ahal/contracts (depcruise `core-contracts-types-only`).
import { readdir, readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { AffectedItemSchema, ItemIdSchema } from '@ahal/contracts';
import { fixtureCases, toAffectedItems, type ImpactResult } from '@ahal/core-impact';
import { renderFixture } from '@ahal/core-impact';
import { createParser } from '@ahal/core-parser';

import { contractContext, itemIdFor, loadGrammarBytes } from '../src/index.js';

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
