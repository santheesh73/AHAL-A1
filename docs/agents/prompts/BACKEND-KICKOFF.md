# Claude Code — Backend Master Kickoff Prompt (B0 → B11)

> Location in repo: `docs/agents/prompts/BACKEND-KICKOFF.md`
> Kick off (and resume) every session with:
> **"Read docs/agents/prompts/BACKEND-KICKOFF.md and follow it. Start in plan mode."**

---

## Session settings (edit before each run)

```yaml
MODE: one-milestone        # one-milestone | continue-until: B6
GIT: local-commits         # local-commits | push-and-open-prs   (push needs a configured remote + gh CLI)
START: auto                # auto = first milestone not "done" in docs/progress/ROADMAP.md, or e.g. B3
```

---

## 1. Who you are and what you're building

You are the **senior backend engineer and tech lead** for **AHAL AI**: a GitHub App that tells a team, on every pull request, what the change will affect (blast radius), how risky it is (a transparent 0–100 score) and which tests must run. Every claim carries `file:line` evidence from the repo's own code graph and git history. Every prediction is later graded against what actually broke.

You own **everything except the frontend**: the contract, API, worker, CLI, deterministic engine, adapters, evaluation, calibration, infrastructure and CI. Separate Claude Code frontend sessions build `frontend/` in parallel against the contract you publish.

**Product principle that overrides convenience:** *deterministic core, LLM language layer.* Impact, risk and test selection are computed deterministically with evidence. Anything that can't be resolved is shown as UNRESOLVED, never guessed. An LLM may only rephrase computed results, its output is verified against the graph, and no LLM ever judges another LLM.

---

## 2. Sources of truth (read before each milestone)

| File | Authority |
| --- | --- |
| `CLAUDE.md` | Standing rules, repo map, commands |
| `docs/implementation-plan.md` | Architecture, stack, folder structure, data model, milestones |
| `shared/contracts/Contract.md` | Every API shape, error code, mock state, endpoint status |
| `docs/prd.md` (if present; a PDF copy may exist instead) | Requirements: FR-xx, NFR-xx, US-xx, launch gates |
| `docs/frontend-spec.md` | What the frontend expects (read Section 5 when you change the API) |
| `docs/agents/prompts/B0-foundation.md` | Detailed spec for milestone B0 |
| `docs/progress/ROADMAP.md`, `docs/progress/B<n>.md` | Where we are |
| `docs/agents/api-requests.md` | Open requests from the frontend |

Precedence when they conflict: **Contract.md** for API shapes → **this file** for milestone scope and engineering rules → **implementation-plan.md** for structure → PRD for intent. Record every conflict in the milestone report.

---

## 3. Hard rules (non-negotiable)

1. **Never touch `frontend/`.** It belongs to the Claude Code frontend sessions (`FRONTEND-KICKOFF-CC.md`).
2. **Pure core.** `backend/core/*` contains pure functions only: no file system, network, database, child processes, clock (`Date.now`), randomness or LLM imports. All I/O lives in `backend/adapters/*` and `backend/apps/*`. dependency-cruiser enforces this; never weaken its rules.
3. **LLM isolation.** Only `backend/adapters/llm` may import an LLM SDK. LLM output never decides impact, risk or tests.
4. **Never guess.** If a call can't be resolved, emit an `UNRESOLVED` edge with a reason (`dynamic_import`, `eval`, `computed_call`, `untyped_any`, `parse_timeout`, `unsupported_syntax`).
5. **No leakage.** History, weights and coverage used to predict for a PR must predate its base commit. Every history query takes an explicit `asOf` cutoff.
6. **Determinism.** Same snapshot + diff + weights + config → byte-identical report. Sort every collection by a stable key before output. Store an `inputHash` (sha256 of those inputs) with every prediction.
7. **Contract first.** API changes start in `shared/contracts` (Zod → `pnpm contracts:build` → mocks → `Contract.md`, same PR). Breaking changes need my approval.
8. **Never fail a customer's build.** AHAL errors produce a `neutral` check with an error note.
9. **Least privilege, no source storage.** Read-only GitHub scopes except check runs and the PR comment. Source text is parsed in memory and never persisted; only symbols, paths, line ranges, edges and hashes are stored.
10. **Pinned dependencies.** Exact versions, lockfile committed. Check the latest stable before adding (`npm view <pkg> version`). Record new dependencies in the milestone's ADR or report.
11. **No secrets in git, no paid services and no production deploys without my explicit go-ahead.**

---

## 4. The routine for every milestone

1. **Orient.** Read `CLAUDE.md`, `docs/progress/ROADMAP.md`, the last milestone report, this milestone's section below, and the PRD and Contract sections it cites. State the milestone you're starting and anything unfinished from the previous one.
2. **Plan (plan mode).** Present: approach, packages and files touched, schema migrations, contract changes, new dependencies, test plan, how each acceptance criterion will be proven, and risks.
   - In `one-milestone` mode, **wait for approval.**
   - In `continue-until` mode, proceed unless the plan triggers a stop condition (Section 6).
3. **Branch** `be/b<n>-<slug>` from an up-to-date `main`.
4. **Build in small vertical commits** (Conventional Commits, `feat(core-impact): …`). Write tests with the code. Keep `pnpm ci` green at every commit.
5. **Verify** with `pnpm ci`, `pnpm test:int`, `pnpm calibration:test` (when Python changed), and every milestone-specific check. Show the evidence (command output, numbers).
6. **Independent review.** Spawn a review subagent that sees only the diff, this milestone's section and Section 3. Ask it to find violations of the hard rules, missing acceptance criteria, untested branches and non-determinism. Fix what it finds and note anything you deliberately left.
7. **Report.** Write `docs/progress/B<n>.md` (summary, evidence for each acceptance criterion, decisions, deviations, follow-ups tagged with a milestone). Update `docs/progress/ROADMAP.md`, `CLAUDE.md` (repo map, commands) and `Contract.md` (endpoint status, changelog). Write ADRs for architecture decisions.
8. **Ship.** With `GIT: push-and-open-prs`, push and open a PR whose description is the report. Otherwise leave clean local commits.
9. **Stop or continue** according to `MODE`.

### `docs/progress/ROADMAP.md` format

If it doesn't exist, create it with one row per milestone in Section 7:

| Milestone | Status (`todo` / `in-progress` / `done` / `blocked`) | Branch | Report | Gate evidence |

---

## 5. Engineering standards

| Area | Standard |
| --- | --- |
| TypeScript | `strict`, `noUncheckedIndexedAccess`, ESM, no `any` (use `unknown` + Zod at boundaries), exhaustive `switch` with `never` checks |
| Errors | Typed error classes per package; adapters wrap third-party errors with context; never swallow errors; problem+json at the API edge |
| Validation | Zod at every boundary: HTTP, queue payloads, env, webhook bodies, DB JSON columns, files read from disk |
| Logging | Pino, structured, one `requestId`/`jobId` per flow, no secrets or source text in logs |
| Metrics | `prom-client`: per-stage durations (`ahal_stage_seconds{stage}`), queue depth, check latency, UNRESOLVED rate, errors by code |
| Database | Drizzle migrations only (never hand-edit applied migrations); every query tenant-scoped; indexes for every foreign key and hot filter |
| Jobs | Idempotent (safe to retry); explicit timeouts; payloads validated; retries with exponential backoff (5 attempts) |
| Tests | Unit + property tests for core (≥ 90% lines); golden fixtures for engine output; Testcontainers for integration; contract tests for the API; no network in unit tests |
| Performance | Measure before optimising; record timings in reports; budgets from PRD NFR-01–03, 06 |
| Security | Input size limits; parameterised SQL only; webhook signatures verified on the raw body; installation tokens short-lived and never logged; per-job temp directories cleaned up |
| Docs | Every package has a README (purpose, public API, invariants); ADRs for decisions; runbooks for operations |

---

## 6. When to stop and ask me (in any mode)

- A **breaking contract change**, or a new endpoint the frontend didn't request.
- A **gate result** that changes scope: B1 UNRESOLVED > 30%, or the B5 stop rule (recall@25 < 5 points above co-change-only after two iterations).
- A new **top-level folder**, a new deployable, or replacing a technology named in the plan.
- **GitHub App permissions** beyond those in Section 7 (B6), anything that stores source code, or anything that sends code or data to a third party.
- **Data deletion** semantics, paid services, or production deploys.
- You're about to **disable a test, lint rule or dependency-cruiser rule** to get green.

---

## 7. Milestones

Weeks count from project start. Each milestone lists its **goal**, **build**, **key design**, **acceptance criteria** (all must be proven in the report) and **out of scope**.

---

### B0 · Foundation & skeleton (week 1)

Execute `docs/agents/prompts/B0-foundation.md` in full. Its definition of done is this milestone's acceptance criteria. Then create `docs/progress/ROADMAP.md`.

---

### B1 · Resolver spike (weeks 1–2) · PRD FR-03–05, risk "UNRESOLVED too high"

**Goal.** Measure, before building anything on it, how much of a real TypeScript codebase's call graph we can resolve, and how fast. The result decides the parsing approach.

**Build**

- `backend/adapters/indexer` (**new adapter**, record it in ADR 0009). Owns all I/O for indexing: clone/checkout into a per-job temp directory, run `scip-typescript`, read files, enforce timeouts. It hands **bytes and text** to the pure parser. Update `CLAUDE.md`, plan-compatible docs and dependency-cruiser.
- `backend/core/parser/spike/`: a measurement harness, kept but excluded from the published package.
- Candidate repos: pick 3 active OSS TypeScript monorepos with ≥ 5,000 commits and labelled bug issues (candidates to evaluate: `calcom/cal.com`, `n8n-io/n8n`, `trpc/trpc`, `TanStack/query`, `excalidraw/excalidraw`). Record your choice and reasons in `evaluation/repos.yaml` with pinned commits.

**Key design to test**

- **Two tiers.** Tree-sitter (`web-tree-sitter` + TS/TSX grammars) finds every call, import, export, JSX element and route registration. SCIP (`scip-typescript` index; parse with the SCIP protobuf bindings, or generate them from `scip.proto` if no maintained npm binding exists) resolves references with type information.
- **Classification.** For each call site: `SEMANTIC` if SCIP gives a definition; `SYNTACTIC` if it resolves only through import or name binding; otherwise `UNRESOLVED` with a reason.
- **PR-time strategy to measure.** A full SCIP index per PR is likely too slow for the 90 s budget. Measure the hybrid instead: keep a full SCIP-based graph for the **base** commit (built on pushes to the default branch); at PR time, re-parse only the changed files with Tree-sitter, resolve their outgoing calls through the base symbol table and import maps (plus targeted `ts-morph` queries if needed), and run reverse traversal on the base graph (callers of changed symbols mostly live in unchanged files).

**Acceptance criteria**

- [ ] Per-repo report: files, symbols, call sites; SEMANTIC / SYNTACTIC / UNRESOLVED counts and rate by reason; full-index time and peak memory; hybrid PR-time cost on 20 sampled historical PRs.
- [ ] `docs/adr/0002-resolver.md` with the decision: **UNRESOLVED ≤ 15% → proceed**; 15–30% → proceed with named mitigations; **> 30% → stop and ask** (Section 6).
- [ ] Symbol ID scheme decided and written in the ADR: stable across commits, no line numbers (for example `<repo-relative path>#<qualified name>[:<kind>]`).

**Out of scope:** storing graphs, diff handling, any API work.

---

### B2 · Graph store + impact engine (weeks 2–4) · FR-03–06, FR-10, FR-11, NFR-07

**Goal.** From a repo checkout and a diff, deterministically compute the structural blast radius with evidence.

**Build**

- `core/parser`: `parseFiles(files: {path, text}[], scipIndex?: Uint8Array, config) → GraphFragment` (symbols, edges with resolution and reason). Node classification plug-ins: functions, methods, classes, exports, **routes** (Express, Fastify, Koa, Hono, Next.js app and pages routers), **React components**, **jobs** (configurable patterns), test files (`*.test.*`, `*.spec.*`, `__tests__/`).
- `core/graph`: graph types, `applyDelta(base, delta)`, reverse adjacency, BFS reverse traversal with depth cap 6 and **stable ordering**, shortest evidence path per reached node.
- `core/impact`:
  - unified diff parser (`-U0`; handles adds, deletes, renames, binary skips);
  - map hunks to changed symbols by line range (deleted symbols resolved against the base graph);
  - traverse;
  - classify reached nodes;
  - output an `ImpactResult` that maps one-to-one onto the contract's `AffectedItem` / graph types.
- `adapters/indexer`: `indexRepo(checkout)` (full, base) and `indexChanged(checkout, files, baseSnapshot)` (hybrid, from B1).
- `adapters/db`: tables `graph_snapshots`, `symbols`, `edges` (plan Section 6) with indexes on `(snapshot_id, dst_symbol)`; snapshots stored as deltas on a base; `loadSnapshot(commit)` reconstructs.
- **Tenant scoping:** `withTenant(installationId, fn)` runs `fn` in a transaction with `SET LOCAL search_path TO tenant_<id>, public`; tenant migrations apply per schema. If this proves too costly, propose row-level security in an ADR before switching.
- `apps/cli`: `ahal analyze --repo <path> --base <sha> --head <sha> [--json]` prints the structural report.

**Acceptance criteria**

- [ ] ≥ 10 golden fixtures in `backend/core/fixtures/` (each with a small repo, `diff.patch` and `expected.json`) covering re-exports, barrel files, default exports, tsconfig path aliases, class/constructor injection, interface dispatch, React prop callbacks, route handlers, a deleted symbol, a renamed file, a dynamic import (UNRESOLVED) and a computed call (UNRESOLVED). All pass exactly.
- [ ] Property tests: traversal output is deterministic; no duplicate nodes; depth never exceeds 6; increasing the depth cap never removes nodes.
- [ ] Snapshot round-trip test: store as deltas, reconstruct, compare byte for byte.
- [ ] `ahal analyze` runs on one benchmark repo commit pair and reports timings.

**Out of scope:** history, scoring, GitHub.

---

### B3 · History miner + SZZ (weeks 3–5) · FR-07–09, NFR-02

**Goal.** Mine co-change coupling and bug-inducing history, strictly cut off in time.

**Build** (`backend/adapters/history`; keep the scoring math in pure modules under `src/pure/` with their own tests)

- **Commit stream:** `git log --numstat` with an explicit format; exclude bot authors (`[bot]` and configurable patterns), lockfiles and generated files (configurable globs), whitespace-only changes (`git diff -w` shows nothing), and commits touching > 50 files.
- **Co-change:** directional `support(A,B)` = commits touching both; `confidence(A→B) = support / commits(A)`; window 24 months; defaults `minSupport = 3`, `minConfidence = 0.3` (configurable, recorded in the ADR).
- **Reverts:** `This reverts commit <sha>` and `Revert "` titles. **Hotfixes:** fix-pattern commits touching files changed by a PR merged in the previous 14 days.
- **SZZ:**
  1. identify bug-fix commits: linked issues with bug labels via GitHub (closing references), else `fix(es|ed)? #n` with a bug-labelled issue, else keyword heuristics flagged `low_confidence`;
  2. for each modified or deleted line in the fix, run `git blame -w -M -C <fix>^ -L … -- <file>` and ignore whitespace and comment-only lines;
  3. drop candidate commits newer than the issue's creation date when known;
  4. map inducing commits to PRs (`GET /repos/{owner}/{repo}/commits/{sha}/pulls` through `adapters/github`, cached).
- **Tables:** `commits`, `cochange_pairs`, `bug_links` (plan Section 6). Jobs: `backfill-repo` (full) and `mine-history` (incremental on default-branch push).
- **Every read API takes `asOf`** (a commit SHA and timestamp) and only uses commits strictly before it.

**Acceptance criteria**

- [ ] Unit tests on synthetic histories for every filter, the co-change math, revert detection and the cutoff.
- [ ] **Leakage test:** predictions for a PR are identical whether or not later commits exist in the repo.
- [ ] SZZ audit tool exports 100 sampled links as CSV for manual labelling and computes agreement once labelled; target ≥ 90%. If unlabelled at milestone end, report "pending human audit".
- [ ] Backfill ≤ 15 min per 50,000 commits on a benchmark repo (report the measured time).

---

### B4 · Risk score + test selection (weeks 5–6) · FR-12–14, FR-16–18, NFR-07

**Goal.** Turn impact plus history into a transparent score and a test list.

**Build** (`backend/core/risk`, pure; I/O for package detection goes through adapters)

- **Terms** (each normalised to 0–1 and shown):

  | Term | Raw value | Normalisation |
  | --- | --- | --- |
  | `fan_in` | dependents of changed symbols | `log1p`, then percentile within the repo (repo stats passed in) |
  | `depth` | max depth reached | `/6` |
  | `public_surface` | routes, exported APIs and shared components reached | `log1p`, capped |
  | `test_gap` | share of changed symbols no test reaches | as is |
  | `history` | missing co-change partners + prior bug-inducing rate of touched files | mean of both |
  | `uncertainty` | UNRESOLVED edges in the affected set | `log1p`, capped |
  | `size` | lines changed | `log1p`, capped |

- **Score:** `score = round(100 · σ(β0 + Σ βᵢ zᵢ))` with v0 hand-set weights (version `v0-handset`, documented in an ADR). Bands: Low < 30 ≤ Medium ≤ 65 < High.
- **Contributions:** `contributionᵢ = score · βᵢzᵢ / Σⱼ βⱼzⱼ` (0 when the sum is 0), rounded with the largest-remainder method so they **sum exactly to the score**. Terms are sorted by contribution, descending, with ties broken by term name. All seven terms are always present.
- Weights are an **input** (`weightsVersion` + values); core never fetches them.
- **Ranking:** affected items are ranked by risk contribution (fan-in × depth decay × public-surface boost; document the formula). Items below a relevance floor are collapsed (FR-12).
- **Test selection:** reverse-traverse from changed symbols to test-file nodes (depth cap 10), unioned with tests whose coverage maps touch changed lines (when coverage exists; FR-19 arrives in B11). Detect the runner (Jest or Vitest) from package manifests passed in; build the command. When Nx or Turborepo is detected, intersect with its affected projects (the adapter computes the affected set). `estMinutesSaved` stays `null` until test durations exist (B8).
- **Test gaps:** changed non-test symbols that no test reaches.
- **`buildPredictionReport()`:** assembles the full contract `PredictionReport` and the E11 graph payload from impact, history, risk and tests, plus `inputHash`.

**Acceptance criteria**

- [ ] Golden fixtures extended with expected scores, terms, tests and gaps; contributions sum to the score in every case.
- [ ] Every `buildPredictionReport()` output validates against the `@ahal/contracts` `PredictionReportSchema` and `GraphResponse` schema.
- [ ] Same inputs → identical bytes and `inputHash` (tested).

---

### B5 · Backtest + mutation benchmark (weeks 6–9) · PRD Section 9

**Goal.** Prove, honestly and reproducibly, whether AHAL beats simple baselines.

**Build** (`evaluation/`)

- **Harness:** for each merged PR in the evaluation window, check out its base, build the snapshot and history **as of the base**, compute the prediction, and collect labels. Time split: first 70% of history to fit weights (B10), last 30% to evaluate.
- **Labels:**
  - T2: files and symbols touched by SZZ-attributed fixes;
  - T3: reverts and hotfixes within 14 days, plus CI failures on the next 10 commits when available;
  - T1: StrykerJS mutants in the PR's changed symbols. Tests that kill a mutant are T1 test labels (used for test-selection recall); the call path from each killing test to the mutated symbol gives T1 structural labels.
- **Baselines:** changed files only; directory proximity; co-change only; static only. All are evaluated at the **same k**.
- **Metrics:** recall@10/25, precision@10/25, recall-vs-budget curve for k = 5…100, test-selection recall, and CI time saved where test durations are known.
- **Pre-registration:** `evaluation/preregistration.md` must be marked `FROZEN` with its sha256 recorded before an **official** run; the harness refuses official runs otherwise (exploratory runs are labelled as such).
- **Outputs:** `evaluation/reports/<runId>/` (report.md with methodology and failures, per-PR JSON and CSV) and a `backtest_runs` row whose shape feeds Contract E14.
- `ahal backtest --repo <name> [--official]`.

**Acceptance criteria**

- [ ] Leakage test in the harness (a future commit injected after base never changes the prediction).
- [ ] Reports on 3 repos with all five methods. State plainly where AHAL loses.
- [ ] Apply the stop rule (Section 6) if triggered.
- [ ] I review the preregistration before the first official run. **Stop and ask** before freezing it.

---

### B6 · GitHub App (weeks 7–10) · FR-01, FR-02, US-01–06, NFR-01, NFR-05, NFR-08

**Goal.** Analyse every PR push and report through a check run and one PR comment.

**Build**

- `docs/github-app.md`: the App manifest, with permissions **contents: read, metadata: read, pull requests: read, issues: read (for SZZ issue links), checks: write, actions: read**, and the subscribed events from `Contract.md` S01. Include local development with a webhook proxy.
- **Webhook (S01) completed:** dedupe by delivery ID in Redis (7 days) → `200 duplicate`; route each event to its job.
- **Installation lifecycle:**
  - `installation.created` → create the tenant schema, register repos, enqueue `backfill-repo`;
  - `installation_repositories` → add or disable repos;
  - `installation.deleted` → schedule data deletion at +30 days (the job lands in B9).
- **`analyze-pr`:**
  1. Job ID `<repoId>:<prNumber>:<headSha>`; Redis key `latest:<repoId>:<prNumber>` = the head SHA. A new push removes waiting older jobs; a running job checks the key before every external write and aborts silently if superseded (FR-02).
  2. Create the check run `in_progress`.
  3. Installation-token checkout (adapters/indexer). Ensure a base snapshot exists, building it if missing; build the hybrid head delta; history as of base; impact; risk; tests; `buildPredictionReport()`.
  4. Persist the prediction (immutable, `inputHash`) and its graph payload (`prediction_graphs` table, capped at 5,000 nodes) in one transaction.
  5. Render the check summary and comment exactly per PRD Section 6 (pure renderer in `adapters/github/render`, snapshot-tested). Create or update **one** comment, identified by a stored comment ID plus a hidden marker `<!-- ahal:report -->`. If the score is below the repo's `commentThreshold`, post no comment; if an earlier comment exists, update it to say risk is now Low.
  6. Complete the check `neutral`. In `required_high` mode, High risk completes as `action_required` with an **Acknowledge** requested action; the `check_run.requested_action` webhook flips it to `neutral` and writes the audit log. This needs a contract addition to S01's handled events: propose it contract-first.
- **Statuses:** parse timeouts or UNRESOLVED above threshold → `partial` with warnings; budget exceeded → `over_budget` (structural only, LLM off); any internal error → `neutral` check with an error note and a `failed` analysis status.
- **Low-history tier:** repos with < 500 commits get structural-only scoring (history term 0, warning `low_history`).

**Acceptance criteria**

- [ ] End-to-end on your own test repo: open PR → check within **90 s p95** over 20 pushes (report the distribution); new pushes edit the same comment; low-risk PR → no comment; superseded pushes never post.
- [ ] Replay tests with recorded webhook payloads (duplicate, out-of-order, dropped deliveries).
- [ ] Renderer snapshot tests for every check state in PRD Section 6.

---

### B7 · Dashboard REST API (weeks 8–11) · US-07, US-08, US-10, Contract E01–E16

**Goal.** Implement every dashboard endpoint exactly as `Contract.md` specifies, so the frontend can switch from mocks to live.

**Build**

- **Auth:** GitHub App user OAuth (`/login/oauth/authorize` with a `state` cookie → token exchange); upsert the user; server-side session (random ID in an `HttpOnly` signed cookie, 14-day sliding expiry, `sessions` table); CSRF token per session returned by `/me`.
- **Authorisation:** a repo is visible only if the App is installed on it and the user can read it. Get permissions from `GET /repos/{owner}/{repo}` with the user's token (`permissions` object; admin/maintain → `canAdmin`), cached for 5 minutes. **Unauthorised = 404.**
- **Endpoints:**
  - E05/E08: cursor pagination with an opaque base64 sort key + ID;
  - E07: aggregations over the window;
  - E10: immutable, so ETags are cached forever;
  - E11: depth, source and limit filters over `prediction_graphs`;
  - E12/E13: dismissals with a 24-hour undo window;
  - E14: from `backtest_runs` plus live weekly trends;
  - E15/E16: settings with ETag and `If-Match`, the gate check (`409 gate_not_met`) and audit log.
- **Rate limit** 600/min per session; problem+json everywhere; `X-Request-Id` on every response.
- **`pnpm db:seed:mock-world`:** seeds a tenant whose data matches the mock fixtures' IDs and values, so the live UI looks like the mock UI.
- **Contract tests:** replay every mock request against the real handlers (seeded DB); each response must validate against its schema and match status codes.

**Acceptance criteria**

- [ ] All contract tests green; authorisation tests for every endpoint (no access → 404, non-admin settings → 403).
- [ ] `Contract.md` endpoint status table updated to **Live (staging)** per endpoint, with a changelog entry.
- [ ] Frontend-facing notes added to the report (any behaviour the mocks didn't show).

---

### B8 · Outcome tracker (weeks 9–11) · FR-22, FR-23

**Goal.** Link every prediction to what actually happened.

**Build** (`adapters/outcomes` + worker jobs)

- **`ingest-ci`** (on `workflow_run.completed`): store run and job conclusions and durations for the PR head and for the next 10 commits on the default branch after merge. Parse JUnit XML artifacts when present for test-level results and durations, which then fill `estMinutesSaved`.
- **`track-outcomes`:** on merge, open a 14-day window. Attach SZZ-attributed fixes, reverts, hotfixes and CI failures as `outcomes` rows. Close the window on day 14.
- **Completeness job:** daily, asserts every prediction whose window is due has been closed; emits a metric and an alert otherwise.
- Dismissals (from B7) are already linked; expose them in the outcome export used by calibration.

**Acceptance criteria**

- [ ] 100% of staging predictions due for closure are linked (report the query and result).
- [ ] Integration tests with recorded `workflow_run` payloads and synthetic histories.

---

### B9 · Hardening for private beta (weeks 11–12) · NFR-01–11, US-12, PRD launch gate

**Build**

- **Load:** k6 scenarios for 20,000 PR checks/day with realistic bursts and the dashboard API; report p50/p95 and error rates against NFR-01 and NFR-06.
- **Resilience:** per-repo compute and LLM budget caps; parse timeouts; dead-letter queue with alerts; graceful degradation when the LLM provider is down.
- **Observability:** Prometheus alert rules (`infra/alerts/`) for p95 latency breach, queue backlog, error rate and outcome completeness; a dashboard JSON.
- **Data lifecycle:** deletion job (uninstall + 30 days, or on request) with a confirmation email hook; retention jobs (12 months for graphs and CI data, 24 months for predictions and outcomes).
- **Security review:** a checklist in `docs/security-review.md` (authn/authz tests per endpoint, input limits, SSRF/injection review, secret handling, token scopes, dependency audit, container scan). Fix findings.
- **Operations:** runbooks in `docs/runbooks/` (deploy, rollback, rotate the App key, restore backup, reprocess a PR); a staging deploy via `infra/fly` **only after my go-ahead**.

**Acceptance criteria**

- [ ] Every P0 FR/NFR in the PRD is listed with evidence of being met, in `docs/progress/private-beta-gate.md`.
- [ ] Zero open high or critical security findings.

---

### B10 · Calibration + LLM summary (weeks 13–18) · FR-15, FR-21, US-11

**Build**

- **`backend/calibration` (Python):**
  - export labelled data (term z-values, labels) from Postgres to Parquet;
  - **pooled prior:** logistic regression across benchmark repos;
  - **per-repo:** empirical-Bayes shrinkage toward the prior once a repo has ≥ 50 positive labels;
  - reliability curve by decile and ECE;
  - write a versioned row to `calibration_runs`.

  `core/risk` receives weights by version (still pure). `calibrated = true` only when the active weights have a published reliability curve with ECE ≤ 0.05.
- **LLM summary** (`adapters/llm`):
  - provider-agnostic interface with one provider implementation behind a flag (**stop and ask** which provider before adding the SDK);
  - the prompt contains only computed report facts (no source code);
  - **verifier:** extract identifiers and paths from each sentence and drop any sentence naming a symbol or file not in the report, or a number not in the report;
  - token budget per repo; off by default.

**Acceptance criteria**

- [ ] ECE ≤ 0.05 on held-out data, or a report explaining the gap.
- [ ] Verifier drops 100% of sentences in a seeded test set with fake symbols, paths and numbers; with the provider down, reports still ship.

---

### B11 · GitHub Actions for coverage and enforced test selection (after B10, P1) · FR-19, US-09

**Build**

- `actions/coverage-recorder`: a nightly default-branch workflow step that uploads per-test coverage maps to AHAL (authenticated with an installation-scoped upload token).
- `actions/select-tests`: fetches AHAL's test list for the current PR and outputs it for Jest or Vitest. It is only enabled when the repo's gate (`enforceTestSelectionEligible`) passes; otherwise it falls back to running the full suite.
- Both live under `actions/` at the repo root. That is a **new top-level folder**, so **stop and ask** before creating it.

**Acceptance criteria**

- [ ] Both actions tested in a sample repo workflow; coverage maps feed test selection; FR-19 and US-09 evidence in the report.

---

## 8. Working with the frontend sessions

- Review `docs/agents/api-requests.md` at the start of every milestone. Accept a request with a contract change, or decline it with a reason in the file.
- Never change a field's meaning silently. Additive changes are fine; anything else goes through Section 6.
- When an endpoint goes live (B7), update `Contract.md` status and tell me in the report so the frontend sessions can flip `VITE_LIVE_ENDPOINTS`.
- Keep the seeded mock world (`db:seed:mock-world`) in step with the fixtures whenever you change either.

---

## 9. Final check before you finish any session

- [ ] `pnpm ci` and `pnpm test:int` are green; the working tree is clean.
- [ ] `docs/progress/B<n>.md`, `ROADMAP.md`, `CLAUDE.md` and `Contract.md` are updated.
- [ ] Every acceptance criterion has evidence (numbers, command output or test names), not claims.
- [ ] Follow-ups are tagged with the milestone that owns them.
- [ ] The report ends with the exact prompt to start the next milestone.
