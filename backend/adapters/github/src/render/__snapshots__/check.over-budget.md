# High risk · 69/100 (neutral)

### AHAL · 🔴 High risk · 69/100 · over budget

Budget reached: structural analysis only (no semantic indexing) until the budget resets.

**Why:** 120 symbols depend on the changed code (+20) · Reaches 6 HTTP routes (+18) · 1,900 lines changed in 31 files (+10)

**Most likely affected** (top 3 of 120)

| # | Symbol | Where | Depth | Source |
| ---: | --- | --- | ---: | --- |
| 1 | `POST /checkout` (route, public) | [src/api/routes/checkout.ts:27](https://github.com/team-ragnarok/storefront/blob/191ff2a7/src/api/routes/checkout.ts#L27) | 1 | static |
| 2 | `GET /cart` (route, public) | [src/api/routes/cart.ts:18](https://github.com/team-ragnarok/storefront/blob/191ff2a7/src/api/routes/cart.ts#L18) | 1 | static |
| 3 | `POST /quotes` (route, public) | [src/api/routes/quotes.ts:15](https://github.com/team-ragnarok/storefront/blob/191ff2a7/src/api/routes/quotes.ts#L15) | 1 | static |

**Tests to run:** 2 of 412 test files

- `src/pricing/__tests__/engine.test.ts` (static)
- `src/api/__tests__/checkout.test.ts` (static)

```bash
pnpm vitest run src/pricing/__tests__/engine.test.ts src/api/__tests__/checkout.test.ts
```

**Not resolved:** 4 references could not be resolved (computed call 3, untyped `any` 1). AHAL does not guess these edges.

> ⚠️ Stopped after 180 s (repo budget); results cover the first 120 of ~410 affected symbols

<sub>`4a6c8e0` → `191ff2a` · weights v0-handset (not calibrated) · [check run](https://github.com/team-ragnarok/storefront/runs/31416397) · [full report](https://app.ahal.dev/predictions/pred_01JDA1P9Q8)</sub>
