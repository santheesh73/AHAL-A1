# Low risk · 22/100 (neutral)

### AHAL · 🟢 Low risk · 22/100

**Why:** 8 symbols depend on the changed code (+7) · Impact propagates 2 levels (+5) · 40 lines changed in 2 files (+4)

**Most likely affected** (top 2 of 8)

| # | Symbol | Where | Depth | Source |
| ---: | --- | --- | ---: | --- |
| 1 | `PromoBanner` (component) | [src/web/components/Banner.tsx:6](https://github.com/team-ragnarok/storefront/blob/4710d475/src/web/components/Banner.tsx#L6) | 1 | static |
| 2 | `computeCartTotals` (function) | [src/cart/totals.ts:57](https://github.com/team-ragnarok/storefront/blob/4710d475/src/cart/totals.ts#L57) | 1 | static |

**Tests to run:** 1 of 412 test files (about 12 min saved)

- `src/config/__tests__/featureFlags.test.ts` (static)

```bash
pnpm vitest run src/config/__tests__/featureFlags.test.ts
```

<sub>`cc18b8b` → `4710d47` · weights v0-handset (not calibrated) · [check run](https://github.com/team-ragnarok/storefront/runs/31416391) · [full report](https://app.ahal.dev/predictions/pred_01JDA1P9Q8)</sub>
