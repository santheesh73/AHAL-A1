# Milestone prompts

Each Claude Code session, backend or frontend, starts from a scoped prompt stored here, so a
session can be re-run or resumed from the repo alone.

## Naming

`<milestone>-<slug>.md`, e.g. `B0-foundation.md`, `B1-resolver-spike.md`, `F2-pr-list-and-report.md`.
Milestone IDs come from `docs/implementation-plan.md` §7 (B0–B10) and §8 (F0–F6).

## Structure

1. Role and goal of the session (one milestone; what is explicitly out of scope).
2. Documents to read, in order, and which wins on conflict.
3. Hard rules (boundaries, determinism, contract-first, no secrets).
4. Work plan in phases, one commit each, with a progress log in `docs/progress/<milestone>.md`.
5. Definition of done and the final report format.
6. Resume instructions if the session stops.

## Rules

- Prompts are versioned like code: change them by PR; never edit a prompt after its session ran — add a
  follow-up prompt instead.
- Kick off a session with (frontend: `FRONTEND-KICKOFF-CC.md`): "Read docs/agents/prompts/<file> and execute it. Start in plan mode."
