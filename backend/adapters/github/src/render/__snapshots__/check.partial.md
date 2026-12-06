# Medium risk · 61/100 (neutral)

### AHAL · 🟠 Medium risk · 61/100 · partial

Partial analysis: some code could not be parsed or resolved (see warnings).

**Why:** 9 calls could not be resolved (+18) · 24 symbols depend on the changed code (+13) · Impact propagates 4 levels (+9)

**Most likely affected** (top 3 of 24)

| # | Symbol | Where | Depth | Source |
| ---: | --- | --- | ---: | --- |
| 1 | `GET /search` (route, public) | [src/api/routes/search.ts:18](https://github.com/team-ragnarok/storefront/blob/5e801568/src/api/routes/search.ts#L18) | 1 | static |
| 2 | `reindexCatalog` (job) | [src/jobs/reindex.ts:12](https://github.com/team-ragnarok/storefront/blob/5e801568/src/jobs/reindex.ts#L12) | 1 | static |
| 3 | `importCatalog` (function) | [src/admin/catalog/import.ts:40](https://github.com/team-ragnarok/storefront/blob/5e801568/src/admin/catalog/import.ts#L40) | 1 | both |

**Tests to run:** 1 of 412 test files

- `src/search/__tests__/indexer.test.ts` (static)

```bash
pnpm vitest run src/search/__tests__/indexer.test.ts
```

**Test gaps:** 1 changed symbol has no test: `ProductDoc` ([src/search/schema.ts:3](https://github.com/team-ragnarok/storefront/blob/5e801568/src/search/schema.ts#L3)).

**Not resolved:** 9 references could not be resolved (parse timeout 6, computed call 2, eval 1). AHAL does not guess these edges.

> ⚠️ 6 files exceeded the 10 s parse budget; their callers are counted as UNRESOLVED
> ⚠️ 9 calls (27%) could not be resolved; the blast radius may be incomplete

<sub>`4a6c8e0` → `5e80156` · weights v0-handset (not calibrated) · [check run](https://github.com/team-ragnarok/storefront/runs/31416400) · [full report](https://app.ahal.dev/predictions/pred_01JDA1P9Q8)</sub>
