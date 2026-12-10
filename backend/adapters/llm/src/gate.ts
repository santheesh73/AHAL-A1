// The LLM gate (B9): every LLM call goes through it. It never throws into an analysis — a report always ships, with
// or without a summary. Guards, in order: the repo's opt-in and provider, its monthly token budget, a circuit
// breaker on the provider, and a per-call timeout. The draft is kept only through `verify` (hard rule 3), which
// B10 implements with verifySummaryAgainstGraph.
import type { PredictionReport, PredictionSummary } from '@ahal/contracts';

import type { LlmProvider, LlmRequest, LlmResponse } from './types.js';

export type LlmGateResult =
  /** No provider configured, or the repository has not opted in. */
  | 'disabled'
  /** The repository's monthly token budget is spent. */
  | 'over_budget'
  /** The breaker is open: the provider failed recently. */
  | 'provider_down'
  /** The call failed or timed out (counts toward opening the breaker). */
  | 'error'
  /** The provider answered; the summary is what survived verification (possibly null). */
  | 'ok';

export interface LlmGateDecision {
  result: LlmGateResult;
  summary: PredictionSummary | null;
  /** Tokens to charge to the repository (input + output of a call that answered). */
  tokens: number;
}

export interface LlmBudget {
  /** The repository's `llmSummary` setting. */
  enabled: boolean;
  tokensPerMonth: number;
  tokensThisMonth: number;
}

export interface CircuitBreakerOptions {
  /** Consecutive failures that open the breaker (default 3). */
  failures?: number;
  /** How long it stays open before one trial call is let through (default 5 min). */
  openMs?: number;
  now?: () => number;
}

/** Closed → open after N consecutive failures → half-open after `openMs` (one trial call) → closed on success. */
export class CircuitBreaker {
  private consecutive = 0;
  private openedAt: number | null = null;
  private trial = false;
  private readonly failures: number;
  private readonly openMs: number;
  private readonly now: () => number;

  constructor(options: CircuitBreakerOptions = {}) {
    this.failures = options.failures ?? 3;
    this.openMs = options.openMs ?? 5 * 60_000;
    this.now = options.now ?? Date.now;
  }

  get state(): 'closed' | 'open' | 'half_open' {
    if (this.openedAt === null) return 'closed';
    return this.now() - this.openedAt >= this.openMs ? 'half_open' : 'open';
  }

  /** Whether a call may go out now (in half-open state, only one at a time). */
  tryAcquire(): boolean {
    const state = this.state;
    if (state === 'closed') return true;
    if (state === 'open' || this.trial) return false;
    this.trial = true;
    return true;
  }

  success(): void {
    this.consecutive = 0;
    this.openedAt = null;
    this.trial = false;
  }

  failure(): void {
    this.trial = false;
    this.consecutive += 1;
    if (this.openedAt !== null || this.consecutive >= this.failures) this.openedAt = this.now();
  }
}

export interface LlmGateOptions {
  /** null until a provider is configured (B10: stop and ask which one before adding its SDK). */
  provider: LlmProvider | null;
  /** Keeps only verified sentences (hard rule 3); null when nothing survives. */
  verify: (draft: string) => PredictionSummary | null;
  breaker?: CircuitBreaker;
  /** Per-call timeout (default 20 s). */
  timeoutMs?: number;
}

export interface LlmGate {
  summarize(request: LlmRequest, budget: LlmBudget): Promise<LlmGateDecision>;
}

const none = (result: LlmGateResult, tokens = 0): LlmGateDecision => ({
  result,
  summary: null,
  tokens,
});

export function createLlmGate(options: LlmGateOptions): LlmGate {
  const breaker = options.breaker ?? new CircuitBreaker();
  const timeoutMs = options.timeoutMs ?? 20_000;
  return {
    async summarize(request, budget) {
      const provider = options.provider;
      if (!provider || !budget.enabled) return none('disabled');
      if (budget.tokensThisMonth + request.maxTokens > budget.tokensPerMonth)
        return none('over_budget');
      if (!breaker.tryAcquire()) return none('provider_down');
      let response: LlmResponse;
      let timer: NodeJS.Timeout | undefined;
      try {
        response = await Promise.race([
          provider.complete(request),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error('LLM call timed out')), timeoutMs);
          }),
        ]);
      } catch {
        breaker.failure();
        return none('error');
      } finally {
        clearTimeout(timer);
      }
      breaker.success();
      const tokens = Math.max(0, response.inputTokens) + Math.max(0, response.outputTokens);
      let summary: PredictionSummary | null;
      try {
        summary = options.verify(response.text);
      } catch {
        summary = null; // a verifier failure drops the draft, never the report
      }
      return { result: 'ok', summary, tokens };
    },
  };
}

/** Tokens a summary may use (output); the gate checks the budget against it before calling. */
export const SUMMARY_MAX_TOKENS = 400;

/**
 * The summary request: computed report facts only, never source code (kickoff B10). B10 refines the wording; the
 * shape of what is sent is fixed here so the gate can be budgeted and tested now.
 */
export function summaryRequest(report: PredictionReport): LlmRequest {
  const facts = {
    score: report.risk.score,
    band: report.risk.band,
    terms: report.risk.terms.map((t) => ({ name: t.name, contribution: t.contribution })),
    itemsTotal: report.itemsTotal,
    items: report.items.slice(0, 10).map((i) => ({ rank: i.rank, id: i.id })),
    warnings: report.warnings.map((w) => w.code),
  };
  return {
    system:
      'Summarise this pull-request risk report in at most three sentences. Use only the facts given; name no ' +
      'symbol, file or number that is not in them.',
    prompt: JSON.stringify(facts),
    maxTokens: SUMMARY_MAX_TOKENS,
  };
}
