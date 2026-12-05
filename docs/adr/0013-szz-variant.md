# ADR 0013 — SZZ variant, fix tiers and leakage through labels

- **Status:** Accepted
- **Date:** 2026-12-05
- **Milestone:** B3
- **Builds on:** [ADR 0012](./0012-history-mining.md)

## Context

FR-08/09 need, for every past commit, whether it is known to have introduced a bug: the "bug-prone files" signal for
B4 and ground truth for B5/B8. The classic route is SZZ: find bug-fixing commits, blame the lines they changed, and
call the commits that last touched those lines bug-inducing. Each step is noisy, and one step — "is this issue a
bug?" — reads *current* GitHub state, which can postdate any cutoff.

## Decision

**Fix tiers** (decreasing confidence, recorded on the commit and on each link):

| Tier | Rule | Link confidence |
| --- | --- | --- |
| `linked_issue` | an issue the fix's PR closes (closing keywords in the PR body) carries a bug label | high |
| `referenced_issue` | the message names `fix(es/ed) #n` / a closing keyword, and issue n carries a bug label | medium |
| `keyword` | fix wording only (`fix:`, "fixes", "bug", "regression", …) | low |

Bug labels match a whole label — optionally prefixed (`type: bug`, `kind/bug`, `t-bug`, an emoji) — of `bug`,
`defect`, `regression` or `crash` (configurable), so `not a bug`, `bug-bounty` or `needs-bug-repro` do not count.
Closing references qualified with another repository (`owner/repo#n`) are skipped. GitHub is optional: without it only
the keyword tier exists. Commits with fix wording are looked up first, then other commits with a PR number, **newest
first**, until the run's lookup cap (default 2,000; 60 requests/hour without a token). Any GitHub failure switches the
rest of the run to the message tiers and is reported (`issueError`) — mining never fails on GitHub.

**PRs are dated.** `GET /commits/{sha}/pulls` also returns backport and release PRs merged long after the commit; their
bodies say nothing about the commit at its own time. Only PRs merged no later than one day after the commit count, and
a `linked_issue` fix is known no earlier than its PR's merge. The REST client (`@ahal/github`, `fetch`, no SDK) keeps only
issue numbers, creation times and label times; titles and bodies are dropped in memory.

**Line selection.** `git diff -U0 -w <fix>^ <fix>` over the fix's counted, non-added files; the removed / modified
old-side lines minus blank, punctuation-only and comment-only lines (per language family). Paths are unquoted as git
prints them (C-quoting, trailing tab for names with spaces).

**Blame.** `git blame --porcelain -w -M -C <fix>^ -L … -- <path>` (whitespace ignored, moves and copies followed).
Dropped: boundary commits, the fix itself, and — when the bug issue's creation time is known — candidates committed
after the issue was opened (they cannot have caused an already reported bug). Candidates are reported at their
mainline owner (the merge that brought them in), grouped per `(fix, inducing)` with the files involved. Blame runs in
a pool (default 8 processes); a path git cannot blame, or a fix whose diff fails, contributes nothing (never guessed)
and is counted (`szzSkippedFiles`, `szzFailedFixes`). Inducing commits without a PR in their subject are mapped to
their PR through GitHub (merged by commit time + 1 day) and stored as `commits.github_pr`.

**Reverts and hotfixes** are links of their own: `This reverts commit <sha>` (resolved against mined SHAs by unique
prefix; high) or a `Revert "<subject>"` title matched in the same run on subjects without their `(#n)` suffix, so
squash reverts match (medium) → the reverted commit; a revert of a revert (a re-land) is not a link; and a fix
commit touching a file changed by a PR merged in the previous 14 days → that PR, attributing each file to the **most
recent** such PR only (attributing to every PR in the window gave up to 18 links per fix on trpc). Hotfix confidence
is one step below the fix's.

**Leakage through labels.** Each link carries `knownAt = max(fix commit time, time the bug label was applied, and for
`linked_issue` the PR's merge time)`, from the issue's `labeled` events (latest application of a currently present bug
label). An event list cut off at the page cap gives an unknown time. A link is usable at `asOf` only if
`knownAt < asOf.timestamp`. A bug label whose application time cannot be found is **not used** (it could postdate any
cutoff). A fix found through a label applied after the cutoff therefore does not exist at that cutoff — the
integration test checks exactly this.

**Audit.** `ahal history audit export` writes a deterministic sample of 100 SZZ links (ordered by FNV-1a of the link
key — no randomness) as CSV with commit URLs and an empty `label` column; `audit score` reads it back and reports
agreement = correct / (correct + incorrect) against the ≥ 90 % target, or **pending human audit** while unlabelled.
The CSV holds SHAs, paths, tiers and URLs only; a cell starting with `=`, `+`, `-`, `@`, tab or CR is prefixed with
`'` so a repository path cannot run as a spreadsheet formula.

## Consequences

- Keyword-tier links are noisy by design and labelled `low`; B4 weighs them by confidence, B5 can evaluate tiers
  separately.
- GitHub-derived tiers reflect GitHub at mining time *filtered by label time*: an issue whose bug label was removed
  later is no longer a bug for any cutoff (we cannot reconstruct label removals cheaply). This errs towards missing
  links, never towards leaking them.
- Commits that touch files without fix wording are never looked up, so a PR that closes a bug issue but says nothing
  about a fix stays unclassified.
- Mass and bot commits can still be blamed as inducing (blame `-w` already skips whitespace reformatting); they are
  excluded from co-change, not from SZZ.
- A fix is classified by its best tier only. When that tier's label postdates a cutoff, the fix contributes nothing at
  cutoffs between the fix and the label, although it was knowable as a keyword fix then (errs towards missing links).
- PR bodies are read as they are today: a closing reference edited into a PR body after the cutoff can raise a fix's
  tier before the edit. Bodies have no edit history in the REST API; B5 can measure how much this matters per tier.
- A revert's SHA prefix is resolved against all mined commits, not only the revert's ancestors (a unique prefix makes
  a wrong match very unlikely).
