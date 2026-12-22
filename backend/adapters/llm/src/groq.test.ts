// The Groq provider against a local fake of the chat completions endpoint (no real Groq call in tests).
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { CircuitBreaker, createLlmGate } from './gate.js';
import { groqProvider, MAX_RESPONSE_BYTES } from './groq.js';

type Handler = (req: IncomingMessage, body: string, res: ServerResponse) => void;

describe('groqProvider', () => {
  let server: Server;
  let baseUrl: string;
  let handler: Handler = (_q, _b, res) => res.end();
  const seen: { headers: IncomingMessage['headers']; body: string; url: string | undefined }[] = [];

  beforeAll(async () => {
    server = createServer((req, res) => {
      let body = '';
      req.on('data', (c: Buffer) => (body += c.toString()));
      req.on('end', () => {
        seen.push({ headers: req.headers, body, url: req.url });
        handler(req, body, res);
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/openai/v1/`;
  });
  afterAll(async () => {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  });

  const json =
    (status: number, value: unknown) => (_q: unknown, _b: unknown, res: ServerResponse) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(value));
    };
  const provider = () => groqProvider({ apiKey: 'gsk_test_key', model: 'test-model', baseUrl });
  const request = { system: 'sys', prompt: '{"score":48}', maxTokens: 400 };

  it('posts a deterministic chat completion and reads the text and usage', async () => {
    seen.length = 0;
    handler = json(200, {
      choices: [{ message: { role: 'assistant', content: 'The risk score is 48.' } }],
      usage: { prompt_tokens: 120, completion_tokens: 12 },
    });
    expect(await provider().complete(request)).toEqual({
      text: 'The risk score is 48.',
      inputTokens: 120,
      outputTokens: 12,
    });
    expect(seen[0]!.url).toBe('/openai/v1/chat/completions');
    expect(seen[0]!.headers.authorization).toBe('Bearer gsk_test_key');
    expect(JSON.parse(seen[0]!.body)).toEqual({
      model: 'test-model',
      temperature: 0,
      max_tokens: 400,
      messages: [
        { role: 'system', content: 'sys' },
        { role: 'user', content: '{"score":48}' },
      ],
    });
  });

  it('a 429 or 500 is an error that names the status, never the key', async () => {
    for (const status of [429, 500]) {
      handler = json(status, { error: { message: 'nope' } });
      const err = await provider()
        .complete(request)
        .then(
          () => null,
          (e: unknown) => e as Error,
        );
      expect(err).toMatchObject({ name: 'GroqError', status, message: `groq: HTTP ${status}` });
      expect(`${err?.name}: ${err?.message}`).not.toContain('gsk_test_key');
    }
  });

  it('a malformed body is an error', async () => {
    handler = (_q, _b, res) => res.end('not json');
    await expect(provider().complete(request)).rejects.toThrow(/not JSON/);
    handler = json(200, { choices: [] });
    await expect(provider().complete(request)).rejects.toThrow(/no message content/);
  });

  it('knows what a failed call cost', async () => {
    const budget = { enabled: true, tokensPerMonth: 10_000, tokensThisMonth: 0 };
    const cost = async () =>
      (await createLlmGate({ provider: provider() }).summarize(request, budget)).tokens;
    handler = json(401, {});
    expect(await cost()).toBe(0);
    handler = json(503, {});
    expect(await cost()).toBe(5);
    handler = json(200, {
      choices: [{ message: { content: '' } }],
      usage: { prompt_tokens: 900, completion_tokens: 400 },
    });
    expect(await cost()).toBe(1300);
    handler = json(200, 'x'.repeat(MAX_RESPONSE_BYTES));
    expect(await cost()).toBe(405);
  });

  it('refuses a body over the size cap and a redirect', async () => {
    handler = json(200, { choices: [{ message: { content: 'x'.repeat(MAX_RESPONSE_BYTES) } }] });
    await expect(provider().complete(request)).rejects.toThrow(/too large/);
    let followed = false;
    handler = (req, _b, res) => {
      if (req.url === '/elsewhere') followed = true;
      res.writeHead(307, { location: '/elsewhere' });
      res.end();
    };
    await expect(provider().complete(request)).rejects.toThrow(/request failed/);
    expect(followed).toBe(false);
  });

  it('missing usage counts as zero tokens (the gate then charges an estimate)', async () => {
    handler = json(200, { choices: [{ message: { content: 'ok' } }] });
    expect(await provider().complete(request)).toEqual({
      text: 'ok',
      inputTokens: 0,
      outputTokens: 0,
    });
  });

  it('through the gate: a hung provider is aborted on timeout and the breaker opens', async () => {
    let closed = 0;
    handler = (req) => req.socket.on('close', () => (closed += 1)); // never answers
    const breaker = new CircuitBreaker({ failures: 2 });
    const gate = createLlmGate({ provider: provider(), breaker, timeoutMs: 50 });
    const budget = { enabled: true, tokensPerMonth: 10_000, tokensThisMonth: 0 };
    for (let i = 0; i < 2; i++)
      expect(await gate.summarize(request, budget, () => null)).toMatchObject({
        result: 'error',
        summary: null,
        tokens: 405, // prompt and full output: the provider may have produced both
      });
    expect(breaker.state).toBe('open');
    expect((await gate.summarize(request, budget)).result).toBe('provider_down');
    // The aborted requests closed their connections.
    await new Promise((r) => setTimeout(r, 50));
    expect(closed).toBe(2);
  });

  it('needs a key and a model', () => {
    expect(() => groqProvider({ apiKey: '', model: 'm' })).toThrow(/API key/);
    expect(() => groqProvider({ apiKey: 'k', model: '' })).toThrow(/GROQ_MODEL/);
  });
});
