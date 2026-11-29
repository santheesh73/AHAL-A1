// Cross-checks the registry against the human-readable Contract.md (§5 endpoint index, §15 mock states).
import { readFileSync } from 'node:fs';

import { endpoints, ERROR_MOCK_STATUSES } from '../../src/index.js';

import { CONTRACT_MD } from './paths.js';

const section = (md: string, n: number): string => {
  const start = md.search(new RegExp(`^## ${n}\\. `, 'm'));
  if (start < 0) throw new Error(`Contract.md has no section ${n}`);
  const rest = md.slice(start + 1);
  const end = rest.search(/^## \d+\. /m);
  return end < 0 ? rest : rest.slice(0, end);
};

export function checkContractMd(md = readFileSync(CONTRACT_MD, 'utf8')): string[] {
  const problems: string[] = [];

  // §5: | E01 | GET | `/auth/github/login` | none | … |
  const index = new Map<string, { method: string; path: string; auth: string }>();
  for (const m of section(md, 5).matchAll(
    /^\| ([ES]\d\d) \| ([A-Z]+) \| `([^`]+)` \| ([a-z+]+) \|/gm,
  )) {
    index.set(m[1]!, { method: m[2]!, path: m[3]!, auth: m[4]! });
  }
  for (const e of endpoints) {
    const row = index.get(e.id);
    if (!row) {
      problems.push(`Contract.md §5 is missing endpoint ${e.id}`);
      continue;
    }
    if (row.method !== e.method)
      problems.push(`${e.id}: method ${e.method} ≠ Contract.md ${row.method}`);
    if (row.path !== e.path) problems.push(`${e.id}: path ${e.path} ≠ Contract.md ${row.path}`);
    if (row.auth !== e.auth) problems.push(`${e.id}: auth ${e.auth} ≠ Contract.md ${row.auth}`);
  }
  for (const id of index.keys()) {
    if (!endpoints.some((e) => e.id === id))
      problems.push(`Contract.md §5 lists ${id}, which is not in the registry`);
  }

  // §15 required mock states: | E04 `/me` | `default.json`, `no-installations.json` |
  const s15 = section(md, 15);
  const table = s15.slice(
    s15.indexOf('**Required mock states**'),
    s15.indexOf('**Endpoint status**'),
  );
  for (const line of table.split('\n')) {
    if (!line.startsWith('| ') || line.startsWith('| Endpoint') || line.startsWith('| ---'))
      continue;
    const [first = '', files = ''] = line.split('|').slice(1, 3);
    const states = new Set([...files.matchAll(/`([a-z0-9-]+)\.json`/g)].map((m) => m[1]!));
    if (/errors/i.test(first)) {
      const want = new Set(ERROR_MOCK_STATUSES.map(String));
      if ([...want].sort().join() !== [...states].sort().join())
        problems.push(
          `Contract.md §15 error fixtures [${[...states].join(', ')}] ≠ registry [${[...want].join(', ')}]`,
        );
      continue;
    }
    const ids = [...first.matchAll(/E\d\d/g)].map((m) => m[0]);
    const registry = new Set(
      endpoints
        .filter((e) => ids.includes(e.id))
        .flatMap((e) => [...(e.mockStates as readonly string[])]),
    );
    if ([...registry].sort().join() !== [...states].sort().join())
      problems.push(
        `Contract.md §15 row ${ids.join('/')}: [${[...states].join(', ')}] ≠ registry [${[...registry].join(', ')}]`,
      );
  }
  return problems;
}
