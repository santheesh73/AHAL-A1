# Medium risk · 55/100 (neutral)

### AHAL · 🟠 Medium risk · 55/100

**Summary (AI, verified against the graph):** Changing quoteShipping affects 2 HTTP routes (POST /checkout and GET /shipping/quote). zoneFor has no test. printLabels usually changes together with src/shipping/rates.ts but is not in this diff.

**Why:** Reaches 2 HTTP routes (+14) · 15 symbols depend on the changed code (+11) · 1 usual co-change partner is not in this diff (+9)

**Most likely affected** (top 3 of 12)

| # | Symbol | Where | Depth | Source |
| ---: | --- | --- | ---: | --- |
| 1 | `POST /checkout` (route, public) | [src/api/routes/checkout.ts:27](https://github.com/team-ragnarok/storefront/blob/baf52b49/src/api/routes/checkout.ts#L27) | 1 | static |
| 2 | `GET /shipping/quote` (route, public) | [src/api/routes/shipping.ts:9](https://github.com/team-ragnarok/storefront/blob/baf52b49/src/api/routes/shipping.ts#L9) | 1 | static |
| 3 | `printLabels` (job) | [src/jobs/labelPrinting.ts:33](https://github.com/team-ragnarok/storefront/blob/baf52b49/src/jobs/labelPrinting.ts#L33) | 1 | history |

**Tests to run:** 2 of 412 test files (about 9.75 min saved)

- `src/shipping/__tests__/rates.test.ts` (static)
- `src/api/__tests__/checkout.test.ts` (static)

```bash
pnpm vitest run src/shipping/__tests__/rates.test.ts src/api/__tests__/checkout.test.ts
```

**Test gaps:** 1 changed symbol has no test: `zoneFor` ([src/shipping/zones.ts:11](https://github.com/team-ragnarok/storefront/blob/baf52b49/src/shipping/zones.ts#L11)).

**Not resolved:** 2 references could not be resolved (computed call 2). AHAL does not guess these edges.

<sub>`2cbe55a` → `baf52b4` · weights v0-handset (not calibrated) · [check run](https://github.com/team-ragnarok/storefront/runs/31416394) · [full report](https://app.ahal.dev/predictions/pred_01JDA1P9Q8)</sub>
