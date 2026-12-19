# @ahal/tsconfig

Shared TypeScript presets.

| Preset | Use for | Module resolution |
| --- | --- | --- |
| `base.json` | Never directly; strict options shared by all presets | — |
| `node.json` | Every Node package in `backend/`, `shared/`, `evaluation/` | `NodeNext` |
| `react.json` | `frontend/` (frontend sessions, F0) | `Bundler` |

`node.json` enables the custom export condition `@ahal/source`: workspace packages export their
`src/*.ts` under that condition, so typecheck, tests and `tsx watch` run without a prior build.
Each package's `tsconfig.build.json` clears `customConditions` so `tsc` builds against
dependencies' `dist/` output.
