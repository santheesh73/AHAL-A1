# Medium risk · 48/100 (neutral)

### AHAL · 🟠 Medium risk · 48/100

**Why:** 17 symbols depend on the changed code (+12) · Reaches 1 HTTP route (+9) · Impact propagates 3 levels (+8)

**Most likely affected** (top 5 of 17)

| # | Symbol | Where | Depth | Source |
| ---: | --- | --- | ---: | --- |
| 1 | `GET /account` (route, public) | [src/api/routes/account.ts:10](https://github.com/team-ragnarok/storefront/blob/04361263/src/api/routes/account.ts#L10) | 1 | static |
| 2 | `GET /orders` (route, public) | [src/api/routes/orders.ts:22](https://github.com/team-ragnarok/storefront/blob/04361263/src/api/routes/orders.ts#L22) | 1 | static |
| 3 | `useSession` (function) | [src/web/hooks/useSession.ts:7](https://github.com/team-ragnarok/storefront/blob/04361263/src/web/hooks/useSession.ts#L7) | 1 | both |
| 4 | `AccountMenu` (component) | [src/web/components/AccountMenu.tsx:15](https://github.com/team-ragnarok/storefront/blob/04361263/src/web/components/AccountMenu.tsx#L15) | 2 | static |
| 5 | `verifyCsrf` (function) | [src/auth/csrf.ts:19](https://github.com/team-ragnarok/storefront/blob/04361263/src/auth/csrf.ts#L19) | 1 | history |

**Tests to run:** 2 of 412 test files (about 6.25 min saved)

- `src/auth/__tests__/session.test.ts` (static)
- `src/api/__tests__/account.test.ts` (static)

```bash
pnpm vitest run src/auth/__tests__/session.test.ts src/api/__tests__/account.test.ts
```

**Test gaps:** 1 changed symbol has no test: `requireUser` ([src/api/middleware/auth.ts:12](https://github.com/team-ragnarok/storefront/blob/04361263/src/api/middleware/auth.ts#L12)).

**Not resolved:** 1 reference could not be resolved (untyped `any` 1). AHAL does not guess these edges.

<sub>`4a6c8e0` → `0436126` · weights v0-handset (not calibrated) · [check run](https://github.com/team-ragnarok/storefront/runs/31416405) · [full report](https://app.ahal.dev/predictions/pred_01JDA1P9Q8)</sub>
