# ADR 0020 — Calibration from labelled PRs, published weights per repository, and a verified Groq summary

- Status: accepted (B10, 2026-12-18)
- Deciders: backend agent; the owner chose Groq as the LLM provider and approved the B10 plan

## Context

B10 (FR-15, FR-21, US-11) asks for risk weights fitted from outcomes (a pooled prior, per-repository shrinkage, a
reliability curve and ECE, versioned runs), `calibrated: true` only with a published curve and ECE ≤ 0.05, and an
optional LLM summary that is verified against the graph, budgeted, off by default and never blocks a report. There is
no production outcome data yet, and the B5 backtest outputs hold neither term values nor unlabelled PRs.

## Decisions

1. **A calibration dataset mode in the backtest** (`ahal backtest --calibration`). PRs are sampled uniformly
   (labelled or not) in a fixed FNV order inside the harness's time split (fit = first 70 %, evaluation = last 30 %),
   each analysed as of its base (hard rule 5). One canonical JSON line per PR: normalized term values, core's score,
   and a binary label (1 = an SZZ-attributed fix, revert or hotfix later). Live outcomes (`outcomes export`, B8) are
   converted into the same rows, so one fitter serves both.
2. **JSONL, numpy, no scikit-learn.** Seven features need a 50-line Newton solver, not a framework; JSONL is the B8
   export format and diffable. (Deviation from the kickoff's Parquet/sklearn suggestion.)
3. **The model is core's model.** The fitter optimises the same sigmoid of the same normalized terms, and evaluates
   probability exactly as core rounds the score (0 without signal), so the reliability curve describes the number
   users see. Term weights are constrained ≥ 0: no term may lower risk, which keeps explanations honest.
4. **Pooled prior + empirical Bayes.** The pooled MAP fit is the prior mean; a repository with ≥ 50 positive fit rows
   gets a MAP fit with a Gaussian prior whose precision comes from the spread of per-repository fits (variance floor
   0.25). Evaluation uses the held-out split only, with a seeded bootstrap interval for ECE.
5. **Weights are data, published to `calibration_runs`** (public migration 0004): version = scope + a hash of the input digest and fit parameters, so
   the same rows give the same version, and republishing a version with different weights is refused; at most one
   active row per scope and key (partial unique index, keys lower-cased). The CLI re-derives `calibrated` (ECE ≤ 0.05
   on ≥ 50 held-out rows, with a curve) rather than trusting the file, and refuses negative term weights. Only
   calibrated versions are activated (`--activate` skips the others; `--allow-uncalibrated` overrides). The worker
   resolves the active rows with calibrated before uncalibrated, then repository before pooled, else `V0_HANDSET`, cached for 5 minutes; a lookup error fails the job
   (retried) rather than scoring with unpublished weights. Golden fixtures stay on V0.
6. **Groq through plain HTTPS, no SDK.** `groqProvider` posts to the OpenAI-compatible chat completions endpoint
   with temperature 0; the gate's timeout aborts the request (`AbortSignal`), non-2xx (429, 5xx) and malformed bodies
   are failures for the circuit breaker. `GROQ_MODEL` has no default: the operator chooses it. The
   `llm-sdk-isolated` rule still holds: only `adapters/llm` talks to the provider.
7. **Facts in, verified sentences out.** `summaryRequest` sends computed facts only (score, band, term explanations,
   top-10 item names and paths, counts, warning codes; never source). `verifySummaryAgainstGraph` keeps a sentence
   only if every backticked or code-like name, path, number (digits, words, ordinals), SHA prefix is in the report or
   graph, wherever it stands in the sentence and however it is glued (`977ms`, `3-977`, `Invoice::charge`,
   full-width digits); URLs, `@mentions`, `#123` and `GH-123` references drop it; at most three sentences. The
   verifier is bound per analysis to that report and graph. A seeded set of 400 hallucinations (20 kinds) and the
   review's bypass list are 100 % dropped in CI.

## Consequences

- The verifier checks entities, not meaning: "`foo` has no tests" about a real `foo` that has one passes. The prompt,
  temperature 0 and the three-sentence cap limit this; it is stated in the security review.
- Benchmark labels are proxies (SZZ/revert/hotfix on three OSS repositories); per-repository refits on live
  outcomes are the path to customer-specific calibration. With ~90 held-out PRs per repository, ECE is noisy: the
  report gives the interval.
- **The first fit missed the target** (`evaluation/reports/b10-calibration/report.md`): held-out ECE 15.7 % pooled,
  14.0–25.6 % per repository, against 13.1 % for v0. The cause is non-stationary labels: tanstack-query's positive rate
  falls from 46 % in the fit split to 13 % held out, mostly SZZ right-censoring (recent PRs have had less time to
  attract a fix). Nothing was activated; v0 stays in force. A fixed SZZ maturity horizon would change the B5
  preregistration's T2 tier, so it is the owner's call.
- Weights changes alter `inputHash` (the weights version is an input), so a re-run after activation is a new
  prediction, as it should be.
- Enabling the summary sends report metadata to Groq for opted-in repositories: documented in
  `docs/security-review.md` and `docs/data-lifecycle.md`; the owner checks Groq's data terms and the model before
  enabling it.
