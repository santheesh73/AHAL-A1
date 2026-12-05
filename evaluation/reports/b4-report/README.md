# B4 — prediction report on trpc PR #8212

`trpc-pr8212.json` is the output of

```bash
node backend/apps/cli/dist/bin.js history backfill --repo <trpc full clone> --out trpc.mined.json
node backend/apps/cli/dist/bin.js analyze --repo <trpc full clone> --base 71daa954e8 --head 65e989608a \
  --repo-name trpc/trpc --pr 8212 --history trpc.mined.json --json
```

(trpc mined to `b0e21b1b82ac`: 3,834 first-parent commits in 21.8 s; the report reads only history strictly before
the base commit.) `prediction.report` validates against `PredictionReportSchema` and `prediction.graph` against
`GraphResponseSchema`. A second run was byte-identical apart from `createdAt` and `durationMs`; `inputHash` was
`sha256:0d29d39696856ae4b3d23f1cc1e8528aa71433c59c6d038bd4bead3368dddb29` both times.

| | |
| --- | --- |
| Risk | 88 / 100, high (v0-handset, uncalibrated): public_surface 26, fan_in 21, size 12, uncertainty 11, depth 7, history 6, test_gap 5 |
| Tests | 6 of 320 test files, vitest, narrowed by Turborepo |
| Test gaps | 13 of 50 testable changed symbols (mostly exported types) |
| Items | 50 shown of 177 (118 changed, 55 affected, 4 missing co-change partners) |
| Timing | 26.3 s total; report stage 0.54 s (incl. reading manifests and hashing both snapshots) |
