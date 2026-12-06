# High risk · 72/100 (neutral)

### AHAL · 🔴 High risk · 72/100

**Why:** Reaches 3 HTTP routes (+21) · 2 of 5 changed symbols have no test (+14) · 42 symbols depend on the changed code (+13)

**Most likely affected** (top 5 of 38)

| # | Symbol | Where | Depth | Source |
| ---: | --- | --- | ---: | --- |
| 1 | `POST /checkout` (route, public) | [src/api/routes/checkout.ts:27](https://github.com/team-ragnarok/storefront/blob/9f2c4e1a/src/api/routes/checkout.ts#L27) | 3 | static |
| 2 | `handleCheckout` (function) | [src/api/routes/checkout.ts:41](https://github.com/team-ragnarok/storefront/blob/9f2c4e1a/src/api/routes/checkout.ts#L41) | 2 | static |
| 3 | `buildOrderSummary` (function) | [src/orders/summary.ts:19](https://github.com/team-ragnarok/storefront/blob/9f2c4e1a/src/orders/summary.ts#L19) | 1 | static |
| 4 | `computeCartTotals` (function) | [src/cart/totals.ts:57](https://github.com/team-ragnarok/storefront/blob/9f2c4e1a/src/cart/totals.ts#L57) | 1 | both |
| 5 | `GET /cart` (route, public) | [src/api/routes/cart.ts:18](https://github.com/team-ragnarok/storefront/blob/9f2c4e1a/src/api/routes/cart.ts#L18) | 2 | static |

**Tests to run:** 14 of 412 test files (about 11.5 min saved)

- `src/billing/__tests__/invoice.test.ts` (both)
- `src/api/__tests__/checkout.test.ts` (static)
- `src/cart/__tests__/totals.test.ts` (both)
- `src/billing/__tests__/refunds.test.ts` (coverage)
- `src/subscriptions/__tests__/proration.test.ts` (static)
- … and 9 more

```bash
pnpm vitest run src/billing/__tests__/invoice.test.ts src/api/__tests__/checkout.test.ts src/cart/__tests__/totals.test.ts src/billing/__tests__/refunds.test.ts src/subscriptions/__tests__/proration.test.ts
```

**Test gaps:** 2 changed symbols have no test: `roundHalfEven` ([src/billing/rounding.ts:12](https://github.com/team-ragnarok/storefront/blob/9f2c4e1a/src/billing/rounding.ts#L12)), `roundToCents` ([src/billing/rounding.ts:31](https://github.com/team-ragnarok/storefront/blob/9f2c4e1a/src/billing/rounding.ts#L31)).

**Not resolved:** 3 references could not be resolved (computed call 2, dynamic import 1). AHAL does not guess these edges.

<sub>`4a6c8e0` → `9f2c4e1` · weights v0-handset (not calibrated) · [check run](https://github.com/team-ragnarok/storefront/runs/31416408) · [full report](https://app.ahal.dev/predictions/pred_01JDA1P9Q8)</sub>
