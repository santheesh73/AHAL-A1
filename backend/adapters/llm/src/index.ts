// @ahal/llm — the only package allowed to import an LLM SDK (dependency-cruiser `llm-sdk-isolated`).
// No SDK is installed until B10. Every LLM sentence is verified against the graph or dropped.
import type { GraphResponse, PredictionReport, PredictionSummary } from '@ahal/contracts';
import { NotImplementedError } from '@ahal/errors';

export interface LlmRequest {
  system: string;
  prompt: string;
  maxTokens: number;
}

export interface LlmResponse {
  text: string;
  inputTokens: number;
  outputTokens: number;
}

/** Provider-neutral interface; one implementation per provider SDK, selected by config (B10). */
export interface LlmProvider {
  readonly name: string;
  complete(request: LlmRequest): Promise<LlmResponse>;
}

export interface VerificationResult {
  /** null when no sentence survived verification. */
  summary: PredictionSummary | null;
  dropped: { sentence: string; reason: string }[];
}

/**
 * Keeps only sentences whose every symbol, file and number is present in the report/graph (B10).
 * Must drop 100% of seeded fake symbols (plan §7, B10 done-when).
 */
export function verifySummaryAgainstGraph(
  _draft: string,
  _report: PredictionReport,
  _graph: GraphResponse,
): VerificationResult {
  throw new NotImplementedError('B10', 'verifySummaryAgainstGraph');
}
