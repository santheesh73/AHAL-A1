-- B9: LLM tokens charged to a repository per month (the LLM gate's budget; E15 usage.llmTokensThisMonth).
ALTER TABLE repo_usage ADD COLUMN llm_tokens bigint NOT NULL DEFAULT 0;
