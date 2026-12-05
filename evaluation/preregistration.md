# AHAL benchmark preregistration

> **Status: DRAFT – NOT FROZEN.** Nothing below is binding until the owner reviews it, the status line reads
> `> **Status: FROZEN**`, and the file's sha256 is recorded in `preregistration.sha256`. `ahal backtest --official`
> refuses to run until then; every other run is labelled **exploratory** (report header, folder name, JSON).
> Every published backtest reports `preregistrationHash` (Contract.md E14).
>
> Protocol as built in B5 (ADR 0015). The kickoff's B5 section stands in for PRD §9, which is not in this
> repository. Items marked **(decide)** are choices the owner must confirm or change before freezing.

## 1. Question

Does AHAL's ranked blast radius find the files a PR's later fixes had to touch better than simple baselines, at
the same review budget (the top k files)?

## 2. Unit, population and sample

- **Benchmark repositories:** the three pinned in [`repos.yaml`](./repos.yaml) (trpc, tanstack-query, cal.com).
  History is mined up to the pin (`ahal history backfill --head <pin>`, keyword tier, no GitHub token **(decide)**).
- **PR:** a first-parent commit C on the default branch (squash merges map one to one to PRs); its base is the
  commit before it on that line.
- **Time split:** by position on the line. The first 70 % is the fit window (B10 weights and any tuning); the last
  30 % is the evaluation window. PRs committed within **60 days of the pin** are excluded so their labels have
  time to appear.
- **Eligible:** not a bot or mass commit (B3 filters); at least one counted TS/JS file (not `.d.ts`); in the
  evaluation window; at least one T2 or T3 label (recall is undefined without labels). The report states the
  eligible and labelled counts.
- **Sample:** labelled PRs ordered by FNV-1a(sha), then sha; the first **100** per repository **(decide)**, or all
  of them when fewer.
- **Evaluation unit:** the file (repo-relative path at the head; old path for deletions). Only TS/JS code files
  count, in labels and rankings alike.

## 3. Prediction protocol (no leakage)

- Each PR is replayed at its base: the graph is indexed at the base and head commits, and history is read with
  `asOf` = the base (commits strictly before it in both time and line position, links known before it).
- Indexing: SCIP on, dependencies **not** installed **(decide)**: production option A installs, which can only
  help AHAL.
- Weights: B4 v0 hand-set (`v0-handset`) until B10; nothing is fitted on the evaluation window.
- A leakage test (fast-check property plus a real-git integration test) proves that appending any later commit
  or link never changes a ranking or the prediction's `inputHash`.

## 4. Ground truth (labels may use the future)

| Tier | Source | Label set for PR C |
| --- | --- | --- |
| T1 | StrykerJS 10.1.1 mutants in C's changed functions, methods and classes (sample of about 10 PRs per repo **(decide)**) | **Test labels:** test files that kill a mutant (test-selection recall). **Structural labels:** files on the shortest head-graph path from a killing test to the mutated symbol |
| T2 | SZZ (B3, ADR 0013) | Counted code files of every later fix whose SZZ link names C as bug-inducing |
| T3 | Reverts and hotfixes | Counted code files of reverts and hotfixes naming C, landing within 14 days. CI failures on the next 10 commits are **not available offline** and are not used |

- Fix files, not the links' own files: a link's files come from blaming the fix, so they are always a subset of
  C's own changed files and would let `changed_files` win by construction.
- **Primary labels:** T2 ∪ T3, including C's own changed files.
- **Secondary ("beyond the diff"):** labels and rankings both without C's changed files. This is where a blast
  radius has to earn its keep.

## 5. Methods (each a ranked list of distinct files, cut at k)

| Method | Ranking |
| --- | --- |
| `ahal` | B4 report graph nodes (unfloored, limit 500) in rank order, each node's file at its first appearance |
| `changed_files` | C's changed files by lines changed (descending), then path |
| `directory` | Changed files, then other base files by directory distance, then path |
| `cochange` | Changed files, then co-change partners at the base (730-day window, every pair) by confidence, support, path |
| `static` | Changed files, then B2 impact items by depth, then symbol ID, mapped to files |

## 6. Metrics

| Metric | Definition |
| --- | --- |
| recall@k | labelled files in the top k ÷ labelled files; k = 10, 25 |
| precision@k | labelled files in the top k ÷ k; k = 10, 25 |
| Recall-vs-budget curve | recall@k for k = 5, 10, 25, 50, 100 |
| Test-selection recall (T1) | killing test files that B4 selected ÷ killing test files |
| CI time saved (T1) | 1 − (selected test files' duration ÷ all test files' duration), from one `vitest --reporter=json` run; omitted when unknown |
| Calibration (ECE) | B10, not part of B5 |

All metrics are macro-averaged over scored PRs (a PR whose replay fails is reported as failed and not scored).
**Primary metric: recall@25, primary labels.**

## 7. Thresholds (proposals)

| Gate | Threshold | Source |
| --- | --- | --- |
| Enforced test selection eligible | test-selection recall ≥ 0.95 | Contract.md E14 example |
| Calibration | ECE ≤ 0.05 on held-out data | Plan §7 (B10) |
| Regression gate on `backend/core/*` changes | > 2 points drop in recall@25 blocks merge | Plan §10 |
| AHAL vs co-change (stop rule) | see §8 | Kickoff §6 |

## 8. Stop rule

If AHAL's recall@25 (primary labels) is below co-change's + 5 points after two iterations, stop and ask the owner
before further engine work (kickoff §6). An iteration may change AHAL only with a diagnosis made on the **fit
window**; the evaluation window is never used to tune. **(decide)** whether the rule must hold on every
repository or on the pooled average; B5 reports both.

## 9. Benchmark repositories

Listed and pinned in [`repos.yaml`](./repos.yaml).

| Name | URL | Commit |
| --- | --- | --- |
| trpc | https://github.com/trpc/trpc | `07180f3a07094649340d864db9f5cb4a22dfbe7b` |
| tanstack-query | https://github.com/TanStack/query | `e7916a9e2eb695531fe3aa7bc9983e3bc734889a` |
| cal-com | https://github.com/calcom/cal.com | `ae027bb70e694e2d2c44569f398d6cbcee0389b1` |

## 10. Known limitations

- SZZ labels come from keyword-tier fixes (no issue links without a token) and the B3 audit is still pending:
  labels are noisy and incomplete.
- A file that a later fix touched for an unrelated reason counts as a label.
- No-install SCIP understates what AHAL sees with dependencies installed.
- T1 runs each repository's own test suite; repositories whose suite cannot run offline give no T1 labels (they
  are reported as failures).

## 11. Sign-off

| Role | Name | Date | Signature |
| --- | --- | --- | --- |
| Product owner | | | |
| Engineering | | | |

Frozen SHA-256 of this file: _not frozen_ (recorded in `preregistration.sha256` when frozen)
