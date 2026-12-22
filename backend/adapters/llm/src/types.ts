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

/**
 * A failed call that knows what it cost: nothing (refused before any work), its prompt, prompt and full output (the
 * answer was lost or cut off), or the tokens the provider reported. Any other error is charged the prompt.
 */
export class LlmCallError extends Error {
  constructor(
    message: string,
    readonly charge: 'none' | 'prompt' | 'full' | { tokens: number },
  ) {
    super(message);
  }
}

/** Provider-neutral interface; one implementation per provider, selected by config (B10: groq). */
export interface LlmProvider {
  readonly name: string;
  /** `signal` aborts the call when the gate's timeout fires (B10): the request must not outlive it. */
  complete(request: LlmRequest, signal?: AbortSignal): Promise<LlmResponse>;
}
