# AHAL AI — Product Requirements Document (v1.0)

> Nov 29, 2026 · @Nikesh
> Markdown transcription of `docs/AHAL-AI-PRD-v1.0.pdf` (the PDF is the original; if they differ, the PDF wins). The two diagrams are described in text.

## 1. Overview

**TL;DR.** AHAL AI is a GitHub App that tells an engineering team, on every pull request, what the change will affect, how risky it is and which tests must run. Every claim carries file:line evidence from the repo's own code graph and git history, never an LLM guess. Every prediction is graded against what actually broke after merge. This PRD specifies **Stage 1 (Predict)** for release; Stages 2–4 are described only to the depth needed to keep Stage 1 compatible with them.

| Field | Value |
| --- | --- |
| Product | AHAL AI — Engineering Risk Intelligence |
| Document status | Draft v1.0 for design-partner review |
| Release in scope | Stage 1 MVP: Prediction Engine, Outcome Store, GitHub surface |
| Target release | Private beta at +3 months; public beta at +6 months |
| Related | AHAL AI — Refined Concept & Architecture (system design detail) |

### Problem

Code review checks whether a diff is correct. Nobody systematically checks what else the diff touches. That knowledge sits in senior engineers' heads.

- **Invisible coupling.** A one-line change to a shared util can reach dozens of call sites, public endpoints and background jobs. The reviewer sees one line.
- **History-only coupling.** Config, migrations and client SDKs often change together with no static link. Static analysis misses this; git history records it.
- **Guesswork test selection.** Teams run everything (slow, expensive CI) or a hand-picked subset (missed regressions).
- **No learning loop.** Review tools predict, observability tools observe, humans act. Nothing ties a PR to the incident it caused.
- **Unverifiable AI review.** LLM review bots describe impact confidently with no evidence, sometimes graded by another LLM.

### Why now

AI-assisted coding is raising PR volume and diff size, so review attention per line is falling. At the same time, type-aware code indexes (SCIP, the TypeScript compiler API) make precise symbol-level graphs cheap to build. Teams are also growing skeptical of AI review comments that can't be checked; AHAL's answer is evidence plus measured accuracy.

### Product principle

**Deterministic core, LLM language layer.** Impact, risk and test selection are computed deterministically with evidence; anything that can't be resolved is shown as UNRESOLVED, never guessed. An LLM may only rephrase computed results, and its output is checked against the graph before anyone sees it. No LLM ever judges another LLM.

## 2. Goals, non-goals and success metrics

### Goals (Stage 1)

1. **Prove accuracy publicly.** Publish a pre-registered backtest in which AHAL's blast radius beats all four baselines at equal budget.
2. **Be useful on every PR.** Give reviewers a ranked, evidence-backed impact summary they can read in 10 seconds.
3. **Cut CI cost safely.** Select the tests a change needs, with recall high enough that teams trust it in CI.
4. **Start the moat.** Link 100% of predictions to their real outcomes from the first install.

### Non-goals (Stage 1)

- Reviewing diff quality, style or security (AI review bots and SAST cover this).
- Languages other than TypeScript/JavaScript.
- Incident diagnosis, any write action, or blocking merges by default.
- LLM-generated content beyond an optional, verified summary.
- Billing, SSO and multi-org admin beyond the GitHub App install.

### Success metrics

| Type | Metric | Target at public beta | Kill / rethink |
| --- | --- | --- | --- |
| North star | PRs where a reviewer acted on AHAL (expanded, ran suggested tests, or added a test for a flagged gap) | ≥ 30% of PRs on active repos | < 10% |
| Accuracy | Recall@25 of actually-affected files (SZZ labels) | ≥ 0.60 and ≥ 10 pts above best baseline | < 5 pts above co-change-only |
| Accuracy | Test-selection recall (mutation labels) | ≥ 0.95 | < 0.90 |
| Value | CI minutes saved on opted-in repos | ≥ 30% vs run-all | < 10% |
| Trust | Dismissal rate of top-5 items | ≤ 25% | > 40% |
| Coverage | UNRESOLVED edge rate in affected sets | ≤ 15% | > 30% |
| Business | Design partners converting to paid | ≥ 3 of 10 | 0 of 10 |

**Guardrail metrics:** PR check p95 latency ≤ 90 s; check failure rate (AHAL error, not a code issue) ≤ 0.5%; zero source code sent to an LLM without opt-in.

## 3. Personas and jobs to be done

**Target customer (beachhead):** product engineering orgs of 10–80 engineers on a TypeScript/JavaScript monorepo, using GitHub and GitHub Actions, with an error tracker and customer SLAs (B2B SaaS, fintech). Repos need ≥ 500 commits of history for full functionality.

| Persona | Role | Job to be done | Today's workaround | What AHAL gives them |
| --- | --- | --- | --- | --- |
| Riya, PR author | Mid-level engineer | "Before I ask for review, tell me what else my change touches." | Grep, ask a senior, hope | Ranked blast radius and test gaps on her own PR |
| Arjun, reviewer | Senior engineer / tech lead | "Show me where this diff is risky so I review the right lines." | Reads the diff; relies on memory of the codebase | Risk score with the terms behind it; top-5 affected items with evidence |
| Meera, eng manager | Engineering manager | "Reduce change-induced incidents and CI spend without slowing the team." | Post-mortems, CI budget alerts | Measured CI savings, change-risk trends, outcome reports |
| Karan, platform owner | DevEx / CI owner | "Run only the tests a change needs, without missing regressions." | Nx/Turborepo affected, run-all on main | Symbol-level test list that plugs into existing CI |
| Buyer | CTO / VP Eng | "Is this tool accurate, and is our code safe?" | Vendor claims | Published backtest, read-only scopes, no code to LLMs by default |

**Not for (yet):** repos with < 500 commits, codebases heavy on reflection or eval, orgs that won't grant read access to CI.

## 4. User stories (Stage 1 MVP)

P0 = required for private beta; P1 = required for public beta; P2 = nice to have.

| ID | Priority | As a… | I want… | Acceptance criteria |
| --- | --- | --- | --- | --- |
| US-01 | P0 | Team admin | to install AHAL with read-only access | Install completes in ≤ 3 clicks; only contents, pull requests, checks and actions (read) scopes requested; repo backfill starts automatically |
| US-02 | P0 | PR author | a blast-radius report on every push to my PR | Check appears within 90 s (p95) of the push; lists affected symbols with depth, file:line links and STATIC/HISTORY/BOTH tags |
| US-03 | P0 | Reviewer | a risk score I can trust | Score 0–100 with band (Low/Medium/High); every contributing term and its value shown; labelled "uncalibrated" until a published backtest exists |
| US-04 | P0 | PR author | to see which tests my change needs | List of selected tests plus a copy-paste Jest/Vitest command; estimated runtime saved vs run-all |
| US-05 | P0 | Reviewer | to see changed code no test reaches | Every changed symbol with no reaching test is listed as a test gap |
| US-06 | P0 | Reviewer | to know what AHAL could not resolve | UNRESOLVED edge count always shown; expanding shows each location and reason (dynamic import, eval, computed call, timeout) |
| US-07 | P1 | Reviewer | to explore the impact visually | "Open graph" link shows an interactive blast-radius graph, filterable by depth and source, loading in ≤ 3 s for 500 nodes |
| US-08 | P0 | Any user | to mark a prediction as wrong | "Wrong" control on each top-5 item with reason codes; stored in the Outcome Store within 1 min |
| US-09 | P1 | Platform owner | to enforce test selection in CI | GitHub Action consumes AHAL's test list; opt-in per repo; only offered after the repo's own backtest passes the Stage 1 test-recall threshold |
| US-10 | P1 | Eng manager | to see measured accuracy and savings for my repo | Repo page shows recall@k from the onboarding backtest, live dismissal rate and CI minutes saved, updated weekly |
| US-11 | P2 | Reviewer | a short plain-English summary | Optional LLM summary, off by default; every symbol it names exists in the computed graph or the sentence is dropped |
| US-12 | P0 | Team admin | to uninstall and have data deleted | All repo data deleted within 30 days of uninstall; confirmation email sent |

## 5. Functional requirements

Each requirement is testable; the verification column says how. "Core" modules must not import any LLM SDK or network client (enforced by FR-24).

| ID | Module | Priority | Requirement | Verified by |
| --- | --- | --- | --- | --- |
| FR-01 | Ingestion | P0 | Receive `pull_request`, `push`, `check_run`, `workflow_run` and `deployment` webhooks; deduplicate by delivery ID; retry with exponential backoff up to 5 times | Replay test with duplicated and dropped deliveries |
| FR-02 | Ingestion | P0 | Process each PR push as one job; a newer push on the same PR cancels the older job | Concurrency test |
| FR-03 | Parser | P0 | Parse TS, TSX, JS, JSX incrementally with Tree-sitter; only changed files re-parsed per push | Benchmark on 1M-LOC fixture |
| FR-04 | Parser | P0 | Resolve symbols with type information via a SCIP index from the TypeScript compiler, including tsconfig paths, re-exports, barrel files and interface dispatch | Fixture repo assertions |
| FR-05 | Parser | P0 | Tag every edge SEMANTIC, SYNTACTIC or UNRESOLVED with a reason; per-file parse timeout 20 s yields UNRESOLVED, never a failed check | Fault-injection test |
| FR-06 | Graph store | P0 | Store symbol, call, import and co-change graphs versioned per commit as deltas; reconstruct any commit's graph | Round-trip test |
| FR-07 | History miner | P0 | Mine co-change pairs with support and confidence over up to 24 months; exclude bots, lockfiles, generated files, formatting-only and > 50-file commits | Unit tests on synthetic history |
| FR-08 | History miner | P0 | Detect reverts and hotfixes; run SZZ to attribute bug-fix commits to inducing PRs | Labelled sample audit (≥ 90% agreement on 100 cases) |
| FR-09 | History miner | P0 | Use only history before a PR's base commit when predicting for that PR | Leakage test in backtest harness |
| FR-10 | Impact engine | P0 | Map diff hunks to changed symbols; traverse reverse call/import graph to depth 6; classify reached nodes as function, export, HTTP route, React component or job | Golden fixtures (≥ 10 diffs) |
| FR-11 | Impact engine | P0 | Merge structural and historical impact; label each edge STATIC, HISTORY or BOTH with evidence | Golden fixtures |
| FR-12 | Impact engine | P1 | Rank affected items by risk contribution; collapse items below a relevance floor | Snapshot tests |
| FR-13 | Risk scoring | P0 | Compute a 0–100 score from fan-in, depth, public surface, test gap, history, uncertainty and size; expose every term | Unit tests; UI check |
| FR-14 | Risk scoring | P0 | Load weights from the calibration service; fall back to v0 hand-set weights labelled "uncalibrated" | Config tests |
| FR-15 | Calibration | P1 | Fit pooled weights across benchmark repos and per-repo weights with shrinkage once a repo has ≥ 50 positive labels; publish a reliability curve | Offline evaluation |
| FR-16 | Test selection | P0 | Select tests that statically reach a changed symbol, unioned with tests whose recorded coverage touches changed lines | Mutation benchmark |
| FR-17 | Test selection | P0 | List changed symbols that no test reaches | Golden fixtures |
| FR-18 | Test selection | P0 | Output a Jest/Vitest file list and a command; when Nx or Turborepo is present, narrow within its affected set | Integration test on sample monorepos |
| FR-19 | Test selection | P1 | Record per-test coverage nightly on the default branch via a provided GitHub Action | Integration test |
| FR-20 | Surfaces | P1 | Interactive graph view of the blast radius, filterable by depth and source | UI acceptance test |
| FR-21 | Language layer | P2 | Optional LLM summary built only from computed output; drop any sentence naming a symbol not in the graph; off by default | Verification unit tests |
| FR-22 | Outcome Store | P1 | Store every prediction with an input hash and link it within 14 days to CI results (PR + next 10 commits on main), SZZ fixes, reverts, hotfixes and dismissals | Data completeness check (100% linked) |
| FR-23 | Outcome Store | P0 | Capture "Wrong" feedback with reason codes: dynamic dispatch, test-only, generated code, not relevant, other | UI + data test |
| FR-24 | Integrity | P1 | CI architecture tests fail the build if a core module imports an LLM SDK or network client, or if golden fixtures fail with the LLM layer disabled | Architecture test suite |

**Outputs of the GitHub check** (FR-02, FR-10–18): a check run with conclusion `neutral` by default, plus one PR comment that is updated in place on each push, never re-posted.

## 6. User experience

AHAL lives where reviewers already work: the GitHub check and one PR comment. It speaks only when the risk is worth a reviewer's attention.

**Diagram — "Low-risk PRs stay quiet; every PR outcome is recorded" (PR-time flow · push to recorded outcome):** Push to PR (webhook received) → Parse + history (changed files only) → Compute report (impact, risk, tests) → *Risk band?* Low risk → check only, no comment → Outcome Store (14-day window). Medium / High risk → comment updated in place → (required mode: High needs ack) → Reviewer acts (run tests, mark wrong) → Outcome Store. Labelled outcomes feed weekly risk calibration.

Low-risk PRs (score < 30) get a neutral check with a one-line summary and no comment. Medium and High PRs get a single comment that is edited on every push.

### PR comment spec (readable in 10 seconds)

1. **Header:** risk band and score (e.g. "High · 72 · uncalibrated") and the top two contributing terms.
2. **Top 5 affected items**, ranked, each with STATIC / HISTORY / BOTH tag, depth and a file:line link.
3. **Tests to run:** count, estimated minutes saved, copy-paste command.
4. **Warnings:** test gaps; UNRESOLVED count with a reason breakdown.
5. **Collapsed details:** full blast radius, history evidence, "Open graph" link.
6. **Feedback:** "Wrong" control per item with reason codes.
7. **Footer:** confidence tier (Full / Standard / Low-history) and a link to the repo's published accuracy.

### Check states

| State | When | What the user sees |
| --- | --- | --- |
| Queued / running | Job accepted | Check "in progress" with expected time |
| Completed | Report ready | Neutral conclusion; summary in check, comment if Medium/High |
| Low-history | Repo < 500 commits | Report with "structural only" badge; history terms omitted |
| Partial | Parse timeouts or high UNRESOLVED | Report plus a warning listing what could not be resolved |
| Over budget | Repo exceeded compute or LLM cap | Structural-only report with a notice to the admin |
| AHAL error | Internal failure | Neutral check with an error note; never blocks merge |

### Modes (per repo, set by admin)

- **Advisory (default):** neutral check, never blocks.
- **Required for High:** High-risk PRs need one reviewer to acknowledge the report.
- **Enforced test selection:** CI runs AHAL's test list instead of the full suite (US-09 gate applies).

### Dashboard (P1)

Repo overview with recall@k from the onboarding backtest, dismissal rate, CI minutes saved and risk distribution over time; per-PR graph view with depth and source filters.

## 7. Non-functional requirements

| ID | Area | Requirement |
| --- | --- | --- |
| NFR-01 | Latency | PR check posted p50 ≤ 30 s, p95 ≤ 90 s after push, for a monorepo up to 1M LOC with a warm graph |
| NFR-02 | Backfill | Initial history and index build ≤ 15 min per 50,000 commits; first PR check available before backfill completes (structural-only) |
| NFR-03 | Graph view | Interactive graph loads ≤ 3 s for 500 nodes; larger graphs collapse to top-N |
| NFR-04 | Availability | Check service 99.5% monthly; if the LLM provider is down, the deterministic report still posts |
| NFR-05 | Reliability | AHAL errors never fail a customer's build; the check concludes `neutral` with an error note |
| NFR-06 | Scale | 500 active repos and 20,000 PR checks/day on the beta infrastructure without degradation of NFR-01 |
| NFR-07 | Determinism | Same commit, diff and weights always produce byte-identical reports (input hash stored) |
| NFR-08 | Cost | Per-repo compute and LLM budget caps; over-cap repos fall back to structural-only mode with a notice |
| NFR-09 | Observability | Per-stage timings, queue depth, UNRESOLVED rate and error rates exported as metrics; alerts on p95 latency breach |
| NFR-10 | Accessibility | Dashboard meets WCAG 2.1 AA; PR comment readable without the graph view |
| NFR-11 | Portability | Core engine runnable as a CLI on a laptop against a local checkout, for backtests and later self-hosting |

## 8. Data, privacy and security

AHAL stores code structure and outcomes, not source code, and asks for the least access each stage needs.

| Data | Stored? | Retention | Notes |
| --- | --- | --- | --- |
| Source code text | No; parsed in memory, discarded after the job | — | Checked out in an ephemeral, per-job sandbox |
| Symbol and call graphs | Yes: symbol IDs, names, file paths, line ranges, edges | 12 months (configurable) | Needed for evidence links and history |
| Git metadata | Yes: commit hashes, authors (hashed), timestamps, file lists | 12 months | Author identity hashed unless the team opts in to per-author views |
| CI and coverage results | Yes: test names, outcomes, durations, line-level coverage maps | 12 months | |
| Predictions and outcomes | Yes | 24 months | Outcome Store; aggregated, anonymised data may train the pooled prior only with opt-in |
| Feedback (dismissals) | Yes, with reason code and optional free text | 24 months | |

**Access.** Stage 1 requests read-only GitHub scopes: contents, metadata, pull requests, checks (write for the check run only), actions (read). No write scopes on code or workflow files.

**LLM data use.** Off by default. When enabled, only computed facts (symbol names, file paths, scores) are sent; raw source is never sent unless an admin explicitly opts in per repo. Providers must offer zero-retention terms.

**Security controls.**

- Per-tenant database schema; encryption at rest (AES-256) and in transit (TLS 1.2+).
- Ephemeral sandboxes per job with no outbound network except GitHub and AHAL internal services.
- GitHub App private key in a managed secrets store, rotated every 90 days.
- Audit log of admin actions and data exports.
- Deletion within 30 days of uninstall or on request (US-12).
- SOC 2 Type I before the first paid enterprise contract; self-host option at the Enterprise tier.

## 9. Evaluation and launch criteria

No accuracy number appears in any pitch or marketing until it comes from a completed, pre-registered run of this protocol.

### Ground truth

| Tier | Source | Labels |
| --- | --- | --- |
| T1 Synthetic | Mutation testing (Stryker) on changed symbols of historical PRs | Behaviour-changing call sites and failing tests |
| T2 Historical | SZZ attribution of bug-fix commits to inducing PRs | Files/symbols a later fix had to touch |
| T3 Operational | CI failures on the next 10 commits; reverts and hotfixes within 14 days | Breakage that surfaced in pipelines |

**Leakage guard:** all graphs, weights and coverage for a replayed PR are rebuilt from data before its base commit; evaluation uses a time split (first 70% to fit, last 30% to test).

### Metrics and baselines

- **Headline:** recall@k (k = 10, 25) against four baselines at the same k: (a) changed files only, (b) directory proximity, (c) co-change only, (d) static only.
- **Also reported:** precision@k, recall-vs-budget curve (k = 5–100), test-selection recall, CI time saved vs run-all and vs Nx/Turborepo affected, UNRESOLVED rate.
- **Benchmark repos:** ≥ 3 active OSS TypeScript monorepos with ≥ 5,000 commits and labelled bug issues, named in the pre-registration. Results, failures and per-PR data are published.

### Launch gates

| Gate | Criteria (all must pass) |
| --- | --- |
| Private beta (+3 months) | All P0 stories and FRs done; UNRESOLVED ≤ 15% on benchmark repos; backtest published; check p95 ≤ 90 s on own repos; zero data-handling defects in security review |
| Public beta (+6 months) | Recall@25 ≥ 0.60 and ≥ 10 pts above best baseline (T2); test-selection recall ≥ 0.95 (T1); dismissal rate ≤ 25% across ≥ 5 design partners for 4 weeks; all P1 items done |
| Enforced test selection (per repo) | Repo's own onboarding backtest shows test-selection recall ≥ 0.95 |
| "Calibrated" label on risk score | Published reliability curve with expected calibration error ≤ 0.05 |

**Stop rule:** if recall@25 is < 5 points above the co-change-only baseline after two iterations, pause GitHub App work and re-scope the wedge to test selection plus the Flight Recorder.

## 10. Release plan and milestones

The backtest ships before the dashboard: proof that predictions match reality comes first. Gate criteria are defined in Section 9.

**Diagram — "Each phase ships only after its gate is met" (release roadmap · 4 phases, 3 gates):**

| Phase | When | Contents |
| --- | --- | --- |
| Foundations | Now to +1 month | Resolver spike, Impact engine v0, Co-change miner, Golden fixtures |
| Private beta | +1 to +3 months | Mutation benchmark, Backtest harness, GitHub App, P0 scope, Outcome Store live |
| Public beta | +3 to +6 months | Calibrated risk score, Dashboard, graph view, Enforced test lists, 5–10 design partners |
| Stage 2 prep | +6 months onward | Flight Recorder, Error-tracker ingest, Diagnosis trials, Python support |

Gates between phases: UNRESOLVED ≤ 15% → private beta gate met → public beta gate met.

The resolver spike runs in weeks 1–2 because it tests the riskiest technical assumption; if UNRESOLVED stays above 30%, the approach changes before any App work begins.

**Explicitly deferred past public beta:** languages beyond TS/JS (Python follows), GitLab/Bitbucket, any write action, Stage 2 diagnosis in production, billing beyond GitHub Marketplace.

**Team and resourcing (assumed):** founder full-time on the engine through private beta; first engineer hired at private beta for the GitHub App and dashboard; design-partner program run by the founder.

## 11. Dependencies, assumptions and risks

### Dependencies

| Dependency | Used for | Fallback |
| --- | --- | --- |
| GitHub App platform and webhooks | All ingestion and surfaces | None in Stage 1 (GitLab later) |
| GitHub Actions | CI outcomes, coverage recording, enforced test selection | Read results via Checks API from other CI |
| Tree-sitter grammars (TS/TSX/JS) | Incremental syntax parsing | — |
| TypeScript compiler / scip-typescript | Type-aware symbol resolution | Syntactic-only mode with higher UNRESOLVED |
| Stryker mutator | T1 benchmark labels | Hand-built mutation scripts |
| Postgres, Redis (BullMQ) | Graph store, queue | — |
| LLM provider (optional) | Summaries only | Feature off; deterministic report unchanged |

### Assumptions

- Beachhead teams use GitHub + GitHub Actions and will grant read access to CI.
- Most breakage relevant to reviewers is reachable through static calls or co-change history.
- Recall@k on SZZ and mutation labels is a fair proxy for real-world usefulness.
- Teams value verifiable evidence enough to prefer AHAL over cheaper LLM "impact" comments.
- The founder can commit focused time to the engine for the first 3 months.

### Risks

| Risk | Likelihood | Impact | Early signal | Mitigation |
| --- | --- | --- | --- | --- |
| Ground-truth labels too sparse or noisy | Medium | High | < 200 T2 labels per benchmark repo | Lean on T1 mutation labels; add issue-tracker links |
| No clear win over co-change baseline | Medium | High | < 5 pts at recall@25 | Stop rule (Section 9) |
| UNRESOLVED rate too high in real TS code | Medium | High | > 30% in resolver spike | Type-aware resolution; coverage-based fallback |
| Alert fatigue; reviewers ignore comments | High | High | Dismissal > 40%, action rate < 10% | Top-5 only, silent on Low risk, ranking tuned on dismissals |
| LLM review tools add cheap "impact" features | High | Medium | Competitor launches | Publish benchmarks; lead with outcome data and evidence |
| Security objection to repo access | Medium | Medium | Lost deals citing access | Read-only scopes, no source storage, self-host roadmap |
| Founder bandwidth | High | High | Milestones slip > 2 weeks | Single focus for first 3 months; hire first engineer at private beta |

## 12. Open questions and glossary

### Open questions

- [ ] Which 3 OSS TypeScript monorepos go into the pre-registration?
- [ ] Are the proposed thresholds (recall@25 ≥ 0.60, test recall ≥ 0.95, dismissal ≤ 25%) the right bar, or should Stage 1 aim higher?
- [ ] Pricing unit: per active repo, per engineer seat, or a hybrid? Test three price points with design partners.
- [ ] Should coverage recording (FR-19) be P0 if static test reachability alone misses the 0.95 recall bar?
- [ ] Is the Low-risk silence rule (no comment below score 30) acceptable to design partners?
- [ ] Which error tracker to integrate first for Stage 2 data collection (logged now, used later)?

### Glossary

| Term | Meaning |
| --- | --- |
| Blast radius | The set of code (symbols, files, routes, components) a change can affect, structurally or historically |
| Co-change | Two files that are frequently modified in the same commit, measured by support and confidence |
| SZZ | An algorithm that traces a bug-fix commit back to the earlier commit that introduced the fixed lines |
| Mutation testing | Injecting small faults into code to see which tests fail, giving exact impact labels |
| SCIP | A language-agnostic code index format for precise symbol definitions and references |
| UNRESOLVED | An edge AHAL cannot determine statically (dynamic import, eval, computed call, timeout); shown, never guessed |
| Recall@k | Share of actually-affected items found in AHAL's top-k predictions |
| Outcome Store | The record linking every prediction to what actually happened after merge |
| Stage gate | The measured threshold AHAL must pass to gain the next level of access |
