import { describe, expect, it } from 'vitest';

import { checkContractMd } from '../scripts/lib/contract-md.js';
import {
  ENDPOINT_IDS,
  endpoints,
  fastifyPath,
  fullPath,
  ProblemDetailsSchema,
} from '../src/index.js';

describe('endpoint registry', () => {
  it('has E01–E16 then S01–S04, in order', () => {
    const expected = [
      ...Array.from({ length: 16 }, (_, i) => `E${String(i + 1).padStart(2, '0')}`),
      ...Array.from({ length: 4 }, (_, i) => `S0${i + 1}`),
    ];
    expect(ENDPOINT_IDS).toEqual(expected);
  });

  it('matches Contract.md §5 (method, path, auth) and §15 (mock states)', () => {
    expect(checkContractMd()).toEqual([]);
  });

  it('detects drift between the registry and Contract.md', () => {
    const md =
      '## 5. Endpoint index\n| E01 | POST | `/auth/github/login` | none |\n## 15. Mocks\n**Required mock states**\n**Endpoint status**\n';
    const problems = checkContractMd(md);
    expect(problems).toContain('E01: method GET ≠ Contract.md POST');
    expect(problems).toContain('Contract.md §5 is missing endpoint E02');
  });

  it('mounts E* under /api/v1 and S* at the root', () => {
    for (const e of endpoints) {
      expect(fullPath(e).startsWith('/api/v1/')).toBe(e.id.startsWith('E'));
    }
    const e09 = endpoints.find((e) => e.id === 'E09')!;
    expect(fastifyPath(e09)).toBe('/api/v1/repos/:repoId/prs/:prNumber');
  });

  it('uses ProblemDetails for every problem+json response and documents 501 on every dashboard route', () => {
    for (const e of endpoints) {
      for (const r of Object.values(e.responses)) {
        if (r.contentType === 'application/problem+json')
          expect(r.schema).toBe(ProblemDetailsSchema);
      }
      if (e.mount === 'api') expect(e.responses[501]).toBeDefined();
    }
  });

  it('declares path params for every {param} in the path', () => {
    for (const e of endpoints) {
      const names = [...e.path.matchAll(/\{(\w+)\}/g)].map((m) => m[1]);
      const params = (e as { request?: { params?: { shape: Record<string, unknown> } } }).request
        ?.params;
      expect(Object.keys(params?.shape ?? {}).sort()).toEqual(names.sort());
    }
  });
});
