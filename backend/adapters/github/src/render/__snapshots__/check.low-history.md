# Medium risk · 34/100 (neutral)

### AHAL · 🟠 Medium risk · 34/100 · low history

**Why:** 9 symbols depend on the changed code (+11) · Impact propagates 2 levels (+8) · 220 lines changed in 5 files (+7)

**Most likely affected** (top 2 of 9)

| # | Symbol | Where | Depth | Source |
| ---: | --- | --- | ---: | --- |
| 1 | `DocsLayout` (component) | [src/layouts/DocsLayout.tsx:12](https://github.com/team-ragnarok/docs-site/blob/934a8f5c/src/layouts/DocsLayout.tsx#L12) | 1 | static |
| 2 | `DocPage` (component) | [src/pages/\[...slug\].tsx:20](https://github.com/team-ragnarok/docs-site/blob/934a8f5c/src/pages/%5B...slug%5D.tsx#L20) | 2 | static |

**Tests to run:** no test reaches the changed code.

**Test gaps:** 1 changed symbol has no test: `buildNav` ([src/lib/nav.ts:5](https://github.com/team-ragnarok/docs-site/blob/934a8f5c/src/lib/nav.ts#L5)).

> ⚠️ Only 312 commits of history: the co-change (history) term is disabled and scores are less reliable

<sub>`ead9394` → `934a8f5` · weights v0-handset (not calibrated) · [check run](https://github.com/team-ragnarok/docs-site/runs/31415983) · [full report](https://app.ahal.dev/predictions/pred_01JDA1P9Q8)</sub>
