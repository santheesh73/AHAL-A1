// The Groq provider (B10, ADR 0020): Groq's OpenAI-compatible chat completions endpoint over plain HTTPS. No SDK and
// no new dependency. The key is sent only in the Authorization header and never appears in errors or logs (they
// name the status, not the request).
import { LlmCallError, type LlmProvider, type LlmRequest, type LlmResponse } from './types.js';

export interface GroqOptions {
  apiKey: string;
  /** Model ID, chosen by the operator (GROQ_MODEL): no default. */
  model: string;
  /** OpenAI-compatible base URL, default https://api.groq.com/openai/v1. */
  baseUrl?: string;
  fetch?: typeof fetch;
}

export class GroqError extends LlmCallError {
  override readonly name = 'GroqError';
  constructor(
    message: string,
    readonly status: number | null,
    charge: LlmCallError['charge'] = 'prompt',
  ) {
    super(message, charge);
  }
}

interface ChatCompletion {
  choices?: { message?: { content?: unknown } }[];
  usage?: { prompt_tokens?: unknown; completion_tokens?: unknown };
}

/** A completion is at most a few KB (`max_tokens`); a body past this is not one. */
export const MAX_RESPONSE_BYTES = 64 * 1024;

/** The body as text, or null (and the connection dropped) once it exceeds `maxBytes`. */
async function readCapped(res: Response, maxBytes: number): Promise<string | null> {
  if (!res.body) return '';
  const chunks: Uint8Array[] = [];
  let size = 0;
  // Leaving the loop early cancels the stream.
  for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
    size += chunk.byteLength;
    if (size > maxBytes) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

const tokens = (v: unknown): number =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.round(v) : 0;

export function groqProvider(options: GroqOptions): LlmProvider {
  if (!options.apiKey) throw new Error('groq: an API key is required');
  if (!options.model) throw new Error('groq: a model ID is required (GROQ_MODEL)');
  const url = `${(options.baseUrl ?? 'https://api.groq.com/openai/v1').replace(/\/+$/, '')}/chat/completions`;
  const doFetch = options.fetch ?? fetch;
  return {
    name: 'groq',
    async complete(request: LlmRequest, signal?: AbortSignal): Promise<LlmResponse> {
      let res: Response;
      try {
        res = await doFetch(url, {
          method: 'POST',
          // The key and the report facts go to the configured host only.
          redirect: 'error',
          headers: {
            authorization: `Bearer ${options.apiKey}`,
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            model: options.model,
            temperature: 0,
            max_tokens: request.maxTokens,
            messages: [
              { role: 'system', content: request.system },
              { role: 'user', content: request.prompt },
            ],
          }),
          ...(signal ? { signal } : {}),
        });
      } catch (e) {
        throw new GroqError(
          signal?.aborted ? 'groq: request aborted' : `groq: request failed (${(e as Error).name})`,
          null,
        );
      }
      if (!res.ok) {
        await res.body?.cancel().catch(() => undefined);
        // 429 (rate limit) and 5xx count as provider failures for the breaker, like any non-2xx.
        throw new GroqError(
          `groq: HTTP ${res.status}`,
          res.status,
          res.status < 500 ? 'none' : 'prompt',
        );
      }
      const raw = await readCapped(res, MAX_RESPONSE_BYTES).catch(() => {
        throw new GroqError('groq: response was cut off', res.status, 'full');
      });
      if (raw === null) throw new GroqError('groq: response too large', res.status, 'full');
      let body: ChatCompletion;
      try {
        body = JSON.parse(raw) as ChatCompletion;
      } catch {
        throw new GroqError('groq: response is not JSON', res.status);
      }
      const content = body.choices?.[0]?.message?.content;
      if (typeof content !== 'string' || content.trim() === '') {
        // A model can spend its whole output on reasoning and answer nothing: that is still billed.
        const spent = tokens(body.usage?.prompt_tokens) + tokens(body.usage?.completion_tokens);
        throw new GroqError(
          'groq: response has no message content',
          res.status,
          spent > 0 ? { tokens: spent } : 'prompt',
        );
      }
      return {
        text: content,
        inputTokens: tokens(body.usage?.prompt_tokens),
        outputTokens: tokens(body.usage?.completion_tokens),
      };
    },
  };
}
