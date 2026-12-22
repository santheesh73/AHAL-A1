# Security layers and guardrails

Branch `be/security-guardrails`, cut from `main` (5c496e8). Committed locally, not pushed.

Status: **code done locally.** GitHub settings are the owner's step (below); CodeQL has not run yet, because it runs only
on GitHub.

## What changed

- **LLM summary:** untrusted names cleaned before the prompt; every sentence must use a closed descriptive vocabulary and
  the report's own risk band; honest token accounting; response capped at 64 KB; no redirects.
- **API:** `Origin` check on writes; sign-in 20/min per IP and each write endpoint 60/min per session; refused requests
  are counted; `no-store` by default; full GCM tags required.
- **Logs:** secrets removed by their shape from every line, on top of field-name redaction.
- **Database:** statement and idle-transaction limits; a connection closed by Postgres no longer ends the process.
- **CI:** gitleaks over the full history, CodeQL, zizmor; two script injections fixed; checkouts keep no credentials.
- **Docs:** [ADR 0022](../adr/0022-guardrails.md), findings F-15 to F-23 in the [security review](../security-review.md),
  `SECURITY.md`, runbook section for a leaked key. Contract 1.6.1 is wording only; schemas are unchanged.

## Verification

| Check | Result |
| --- | --- |
| `pnpm run ci` | exit 0 |
| Integration: db / API / worker | 50 / 219 (unit + int) / 34 passed |
| Integration: indexer / history / CLI | 6 / 6 / 4 passed |
| API line coverage | 94.89 % (gate 85 %) |
| gitleaks, whole history | no leaks |
| zizmor, medium and above | no findings |
| CodeQL | not run: GitHub only |

## Independent review

3 must-fix, 6 should-fix, 4 nits. All are addressed, with the failing inputs it listed as tests. Two suggested
tests were not added: the order of 401/403 before 422 on an invalid body, and that dropped text never reaches the log. The largest: the first output guardrail was a phrase blocklist and let most hostile sentences through, so
it was replaced by the closed vocabulary.

A second check then found false absolutes ("no callers are affected", "every changed function is tested") passing. They
are dropped now, with tests. Every term explanation in the golden reports still passes the filter.

## Not verified

- No real Groq call was made, so how many true sentences a real model loses to the vocabulary is unknown. The summary is
  off by default; check `ahal_llm_guardrail_total` on staging before relying on it.
- By design, true sentences that use a band word for anything else ("the highest risk contribution"), an evaluative word,
  or an absolute that is not AHAL's own wording are dropped.
- CodeQL may report findings on its first run.
- The API limits are counted per instance, in memory: with two instances a client gets up to twice the limit.

## Owner steps on GitHub

This environment is not allowed to change repository settings.

1. *Settings → Advanced Security* (or *Code security*): turn on **Secret scanning**, then **Push protection**.
2. Same page: turn on **Private vulnerability reporting**; `SECURITY.md` points to it.
3. After this branch's checks have run once on a pull request, *Settings → Rules → Rulesets → New branch ruleset* for the
   default branch, enforcement **Active**:
   - **Restrict deletions** and **Block force pushes**;
   - **Require a pull request before merging**, 0 approvals (you can still merge your own);
   - **Require status checks to pass**: every `ci` and `security` job and `ownership boundary`. Leave out `contracts`: it
     runs only when `shared/contracts` changes and would block every other pull request.
4. Replace `@OWNER` in `.github/CODEOWNERS`.
