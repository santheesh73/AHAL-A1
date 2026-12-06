# Low risk · 12/100 (neutral)

### AHAL · 🟢 Low risk · 12/100

**Why:** 18 lines changed in 1 file (+4) · 2 symbols depend on the changed code (+3) · Impact propagates 1 level (+2)

**Most likely affected** (top 2 of 2)

| # | Symbol | Where | Depth | Source |
| ---: | --- | --- | ---: | --- |
| 1 | `MainLayout` (component) | [src/web/layouts/MainLayout.tsx:11](https://github.com/team-ragnarok/storefront/blob/47231e95/src/web/layouts/MainLayout.tsx#L11) | 1 | static |
| 2 | `CheckoutLayout` (component) | [src/web/layouts/CheckoutLayout.tsx:9](https://github.com/team-ragnarok/storefront/blob/47231e95/src/web/layouts/CheckoutLayout.tsx#L9) | 1 | static |

**Tests to run:** 1 of 412 test files (about 13 min saved)

- `src/web/components/__tests__/Footer.test.tsx` (static)

```bash
pnpm vitest run src/web/components/__tests__/Footer.test.tsx
```

**Not resolved:** 1 reference could not be resolved (dynamic import 1). AHAL does not guess these edges.

<sub>`911ef4b` → `47231e9` · weights v0-handset (not calibrated) · [check run](https://github.com/team-ragnarok/storefront/runs/31416402) · [full report](https://app.ahal.dev/predictions/pred_01JDA1P9Q8)</sub>
