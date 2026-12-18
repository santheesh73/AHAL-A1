// Provider-neutral LLM types (no SDK; B10's Groq provider is a plain HTTPS call).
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

/** Provider-neutral interface; one implementation per provider, selected by config (B10: groq). */
export interface LlmProvider {
  readonly name: string;
  /** `signal` aborts the call when the gate's timeout fires (B10): the request must not outlive it. */
  complete(request: LlmRequest, signal?: AbortSignal): Promise<LlmResponse>;
}
