// Provider-neutral LLM types (no SDK here; one implementation per provider arrives in B10).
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
