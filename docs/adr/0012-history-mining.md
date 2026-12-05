# ADR 0012 — History mining: first-parent line, filters, co-change and the `asOf` cutoff

- **Status:** Accepted
- **Date:** 2026-12-05
- **Milestone:** B3
- **Builds on:** [ADR 0010](./0010-graph-snapshot-storage.md) (tenant schemas)

## Context

B3 adds the second signal source: what a repository's own history says about a change — which files usually change
with the ones touched (co-change), and which commits are known to have introduced bugs (ADR 0013). Hard rule 5 says
history used for a PR's prediction must predate its base commit; B5 backtests replay thousands of past PRs, so a
single leaked fact inflates every number we report. Tenants are customer repositories: we may store derived facts,
never source text, and we should not keep personal data we do not need.

## Decision

**Which history.** The default branch's **first-parent line** (`git log --first-parent -m --diff-merges=first-parent`):
each mined commit is one step of the branch, a merge is diffed against its first parent, so a PR counts once whether
the repository squashes or merges. Each mined commit gets `seq`, its position on the line (oldest = 0). Feature-branch
commits are not mined but are mapped to the merge that brought them in (`mainlineOwners`), which is what SZZ and
revert detection report.

**What is stored** (tenant migration `0001_history.sql`): per commit `seq`, parents, committer/author time,
bot / mass flags, exclusion reason, PR number from the subject, PR number found through GitHub (`github_pr`, kept
separate so hotfix detection never depends on lookups), revert target, fix tier. **No author identity** — the author
name and email are read in memory for bot detection only (an unsalted email hash was dropped in review: reversible by
dictionary and unused); per file path, old path, status, numstat, whitespace-only, excluded, counted.
**Commit messages are read in memory only** (to derive flags) and never stored. Bug links (ADR 0013) and a
watermark (`history_state`) complete it. GitHub issue titles and bodies are never read into storage.

**Noise filters** (each excluded commit carries its reason): bot authors (name or email containing `[bot]`, or matching configurable regexes: dependabot,
renovate, github-actions, greenkeeper, snyk-bot, `noreply@github.com`), excluded paths (lockfiles, `dist/`, `build/`, generated, `*.min.js`, `*.map`, `*.snap`,
`CHANGELOG.md`; configurable globs, `picomatch`), whitespace-only files (`git log -w`: a text file with a raw entry
but no numstat line), mass commits (> 50 counted files, after path exclusion), and commits left with no counted file.

**Co-change.** Directional, inside a 24-month window ending at the cutoff:
`support(A,B)` = counted commits touching both; `confidence(A→B) = support / commits(A)`; kept when
`support ≥ 3` and `confidence ≥ 0.3` (kickoff defaults, configurable). Renames inside the window are followed
backwards, so a moved file keeps its history under its newest name. `missingPartners(changed)` lists the usual
partners a change does not touch — B4's `history` risk term.

**The cutoff.** Every read takes `asOf = { sha, timestamp }` (the PR's base commit and its committer time). A commit
is visible iff `sha ≠ asOf.sha`, `committedAt < timestamp`, **and**, when the base is on the mined line,
`seq < seq(asOf.sha)` — either condition alone can be fooled (clock skew; a base off the line). A bug link is visible
iff `knownAt < timestamp` and its fix commit is visible (ADR 0013 defines `knownAt`). The store applies the cutoff in
SQL (`historyAt`), the pure `historyView` applies it again; there is no read without `asOf`.
`cochange_pairs` is a dashboard read model over the window ending at the mined head; predictions never read it.

**Mining runs.** `backfill-repo` mines everything; `mine-history` continues from the watermark (`since..head`) and
must continue the stored first-parent line — if the stored head is no longer an ancestor, or the first new commit's
first parent is not the stored head (force-push / rewrite), the repository's history is cleared and mined in full.
Jobs on one repository are serialised by a Postgres advisory lock (`ahal-history:<installation>:<repo>`), and a job
whose head is an ancestor of the stored head (an out-of-order push event) is a **stale no-op**: it neither re-mines
nor moves the watermark back. Co-change and rename following order commits by `seq`, not by commit time (clock
skew).
Logs are streamed (`gitStream` in `@ahal/indexer`, same hardening as `git`): a 50k-commit `--numstat` log does not
fit a buffer.

## Consequences

- Leakage is testable: the integration test mines a repository and a copy with later commits (later fixes blaming
  pre-cutoff commits, a bug label applied after the cutoff) and requires byte-identical reads at the cutoff; a pure
  property test does the same on random histories.
- Squash and merge workflows give the same counts. Commits pushed directly to the default branch count like PRs.
- Moves outside the window, copies, and cross-file renames that git's `-M` misses are not followed; a moved file's
  bug rate is per path.
- Records are split only where the record separator (`0x1e`) is followed by a 40-hex SHA and the field separator, so a
  stray `0x1e` in a message no longer breaks parsing; a `0x1f` inside an author name or email would still shift fields
  and fail loudly (`LogParseError`) rather than mis-attribute.
- The mass-commit rule counts **counted** files (after path exclusion), not all touched files: a dependency bump that
  rewrites 200 lockfiles plus 3 sources is not a mass commit. Deliberate deviation from the spec's "> 50 files".
- Mode-only changes are treated like whitespace-only changes (no content changed).
- Revert-by-title matching (`Revert "<subject>"` without a SHA) only works within one mining run, because subjects are
  not stored.
