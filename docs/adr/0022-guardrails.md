# ADR 0022 — In-house LLM guardrails and value-based secret scrubbing

- Status: accepted (2026-12-22)
- Deciders: backend agent; the owner chose in-house checks over a guardrails framework

## Context

The LLM summary (ADR 0020) is posted on pull requests. Its inputs include file paths and symbol names, which the PR
author chooses, so a prompt injection needs no more than a file name. The verifier dropped every unknown name and number,
but not a sentence that is made of true names and still misleads: "low risk" for a high one, or "safe to merge".

## Decisions

1. **In-house, pure and deterministic, in `adapters/llm`.** No framework, no second model as judge: those add a service,
   a cost and a non-deterministic answer to a feature of three sentences.
2. **Input side: names are data.** Hidden characters are stripped, lengths capped, prose-like names, stock injections and
   secret shapes withheld, and the system prompt declares the JSON untrusted. This lowers the odds; nothing relies on it.
3. **Output side: a closed vocabulary, not a list of bad phrases.** The first version matched harmful phrases, and the
   independent review got about 60 of 95 hostile sentences through it. Now a sentence may use only listed descriptive
   words (`VOCABULARY`), plus names and numbers the entity check verifies. Words that judge, approve or instruct are not
   on the list. Also dropped: a band other than the report's or a negated one, a name used as an opinion ("the change is
   `approved`", where `approved/` is a real directory), markup, hidden characters, letters of another script.
   The same holds for absolutes: a claim about everything or nothing ("no callers are affected", "every change is
   tested") stays only in the words of a term's own explanation, or when it admits a gap. A stated score must be the
   report's.
4. **Fail closed, per sentence.** The vocabulary drops true sentences too. The prompt asks for plain descriptive words,
   and the report ships without what is dropped.
5. **A failed call is charged what it may have cost.** Missing usage is estimated at one token per three bytes; a refused
   request (4xx) costs nothing, a server error its prompt, a timeout or cut-off answer its prompt and full output.
6. **Secrets are recognised by value** in `lib/errors/src/secrets.ts`, shared by the logger (every finished line) and the
   prompt. Lines are scrubbed after JSON escaping, so patterns also match after `\n` and the like. Field-name redaction
   stays as the first layer.
7. **Drops are counted, never quoted.** `ahal_llm_guardrail_total{reason}` and one log line with the reasons: dropped
   text is attacker-shaped.

## Consequences

- The rules are English. The prompt asks for English, and another script is dropped.
- A false statement about a real entity in ordinary words ("`a` calls `b`") is still possible, as in ADR 0020.
- This is a strong filter, not a proof: allowed words can still state something false about how
  two real names relate. Watch
  `ahal_llm_guardrail_total{reason="off_vocabulary"}` once a real model runs: if most sentences drop, add neutral words
  (with a line in `guardrails.test.ts`), never evaluative ones.
- `statement_timeout` is sent as a connection parameter. A transaction-mode pooler such as PgBouncer may refuse it: set
  the limits on the database role there instead.
