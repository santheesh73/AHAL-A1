import { describe, expect, it, vi } from 'vitest';

import { CircuitBreaker, createLlmGate, type LlmBudget } from './gate.js';
import type { LlmProvider } from './types.js';

const request = { system: 's', prompt: 'p', maxTokens: 100 };
const budget: LlmBudget = { enabled: true, tokensPerMonth: 10_000, tokensThisMonth: 0 };
const verified = { text: 'Verified.', verified: true as const };

const provider = (impl: LlmProvider['complete']): LlmProvider => ({ name: 'fake', complete: impl });

describe('LLM gate', () => {
  it('is disabled without a provider or without the repository opting in', async () => {
    const complete = vi.fn();
    expect(
      await createLlmGate({ provider: null, verify: () => verified }).summarize(request, budget),
    ).toEqual({ result: 'disabled', summary: null, tokens: 0 });
    expect(
      await createLlmGate({ provider: provider(complete), verify: () => verified }).summarize(
        request,
        {
          ...budget,
          enabled: false,
        },
      ),
    ).toMatchObject({ result: 'disabled' });
    expect(complete).not.toHaveBeenCalled();
  });

  it('skips the provider when the call could take the repository over its monthly budget', async () => {
    const complete = vi.fn();
    const gate = createLlmGate({ provider: provider(complete), verify: () => verified });
    expect(
      await gate.summarize(request, { ...budget, tokensPerMonth: 1_000, tokensThisMonth: 901 }),
    ).toEqual({ result: 'over_budget', summary: null, tokens: 0 });
    expect(complete).not.toHaveBeenCalled();
  });

  it('charges the tokens of an answer and keeps only what verification keeps', async () => {
    const answer = provider(() =>
      Promise.resolve({ text: 'draft', inputTokens: 40, outputTokens: 20 }),
    );
    expect(
      await createLlmGate({ provider: answer, verify: () => verified }).summarize(request, budget),
    ).toEqual({
      result: 'ok',
      summary: verified,
      tokens: 60,
    });
    expect(
      await createLlmGate({ provider: answer, verify: () => null }).summarize(request, budget),
    ).toEqual({
      result: 'ok',
      summary: null,
      tokens: 60,
    });
    const throwing = () => {
      throw new Error('verifier bug');
    };
    expect(
      await createLlmGate({ provider: answer, verify: throwing }).summarize(request, budget),
    ).toMatchObject({
      result: 'ok',
      summary: null,
    });
  });

  it('a provider that is down: errors and timeouts open the breaker, a trial call later closes it', async () => {
    let t = 0;
    const breaker = new CircuitBreaker({ failures: 3, openMs: 1_000, now: () => t });
    let up = false;
    const complete = vi.fn(
      (): Promise<{ text: string; inputTokens: number; outputTokens: number }> =>
        up
          ? Promise.resolve({ text: 'x', inputTokens: 1, outputTokens: 1 })
          : new Promise(() => undefined),
    );
    const gate = createLlmGate({
      provider: provider(complete),
      verify: () => verified,
      breaker,
      timeoutMs: 5,
    });
    for (let i = 0; i < 3; i++)
      expect((await gate.summarize(request, budget)).result).toBe('error');
    expect(breaker.state).toBe('open');
    expect(await gate.summarize(request, budget)).toEqual({
      result: 'provider_down',
      summary: null,
      tokens: 0,
    });
    expect(complete).toHaveBeenCalledTimes(3);
    t = 1_000;
    expect(breaker.state).toBe('half_open');
    // A failed trial re-opens it at once.
    expect((await gate.summarize(request, budget)).result).toBe('error');
    expect(breaker.state).toBe('open');
    t = 2_000;
    up = true;
    expect(await gate.summarize(request, budget)).toMatchObject({ result: 'ok', tokens: 2 });
    expect(breaker.state).toBe('closed');
  });

  it('charges an estimate when usage is missing, and the prompt of a failed call', async () => {
    const big = { system: '', prompt: 'x'.repeat(300), maxTokens: 10 };
    const silent = provider(() =>
      Promise.resolve({ text: 'y'.repeat(30), inputTokens: 0, outputTokens: 0 }),
    );
    expect((await createLlmGate({ provider: silent }).summarize(big, budget)).tokens).toBe(110);
    const failing = provider(() => Promise.reject(new Error('down')));
    expect(await createLlmGate({ provider: failing }).summarize(big, budget)).toEqual({
      result: 'error',
      summary: null,
      tokens: 100,
    });
  });

  it('counts the prompt in the budget check before calling', async () => {
    const complete = vi.fn();
    const gate = createLlmGate({ provider: provider(complete) });
    const big = { system: '', prompt: 'x'.repeat(300), maxTokens: 10 };
    expect(
      (await gate.summarize(big, { ...budget, tokensPerMonth: 1_000, tokensThisMonth: 900 }))
        .result,
    ).toBe('over_budget');
    expect(complete).not.toHaveBeenCalled();
  });

  it('a per-call verifier overrides the default; without either nothing is kept', async () => {
    const answer = provider(() =>
      Promise.resolve({ text: 'draft', inputTokens: 1, outputTokens: 1 }),
    );
    const gate = createLlmGate({ provider: answer, verify: () => null });
    const perCall = vi.fn(() => verified);
    expect(await gate.summarize(request, budget, perCall)).toMatchObject({ summary: verified });
    expect(perCall).toHaveBeenCalledWith('draft');
    expect(await createLlmGate({ provider: answer }).summarize(request, budget)).toMatchObject({
      result: 'ok',
      summary: null,
      tokens: 2,
    });
  });

  it('a timeout aborts the request it gave up on', async () => {
    let signal: AbortSignal | undefined;
    const gate = createLlmGate({
      provider: provider((_req, s) => {
        signal = s;
        return new Promise(() => undefined);
      }),
      timeoutMs: 5,
    });
    expect((await gate.summarize(request, budget)).result).toBe('error');
    expect(signal?.aborted).toBe(true);
  });

  it('lets one trial call through while half-open', () => {
    let t = 0;
    const breaker = new CircuitBreaker({ failures: 1, openMs: 10, now: () => t });
    breaker.failure();
    expect(breaker.tryAcquire()).toBe(false);
    t = 10;
    expect(breaker.tryAcquire()).toBe(true);
    expect(breaker.tryAcquire()).toBe(false);
    breaker.success();
    expect(breaker.tryAcquire()).toBe(true);
  });
});
