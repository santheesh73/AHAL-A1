import { HttpResponse, delay, http, passthrough, type HttpHandler } from 'msw';

import type { MockEnvelope } from '@ahal/contracts';


import { envelopeFor, mockEndpoints } from './registry';
import { getMockState } from './state';

import { apiOrigin, env } from '@/lib/env';

export interface HandlerOptions {
  /** Milliseconds to wait before answering. */
  latency: () => number;
  /** Endpoint IDs answered by the real API (VITE_LIVE_ENDPOINTS). */
  liveEndpoints?: readonly string[];
}

/** Browsers refuse to let scripts set these on a Response; the fixtures carry them for docs only. */
const DROPPED_HEADERS = new Set(['set-cookie']);

export function envelopeToResponse(envelope: MockEnvelope): Response {
  const headers = new Headers();
  for (const [name, value] of Object.entries(envelope.headers ?? {})) {
    if (!DROPPED_HEADERS.has(name.toLowerCase())) headers.set(name, value);
  }
  if (envelope.body === undefined) return new HttpResponse(null, { status: envelope.status, headers });
  if (!headers.has('Content-Type')) {
    headers.set(
      'Content-Type',
      envelope.status >= 400 ? 'application/problem+json' : 'application/json',
    );
  }
  return new HttpResponse(JSON.stringify(envelope.body), { status: envelope.status, headers });
}

/** Seeded PRNG (mulberry32) so browser latency is varied but repeatable. */
export function seededLatency(seed = 42, min = 300, max = 800): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    const r = ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    return Math.round(min + r * (max - min));
  };
}

/** One handler per registry endpoint, answering with the fixture of its active state. */
export function createHandlers({
  latency,
  liveEndpoints = env.VITE_LIVE_ENDPOINTS,
}: HandlerOptions): HttpHandler[] {
  const live = new Set(liveEndpoints);
  return mockEndpoints.map((endpoint) => {
    const method = endpoint.method.toLowerCase() as 'get' | 'post' | 'patch' | 'delete' | 'put';
    return http[method](`${apiOrigin}${endpoint.mswPath}`, async () => {
      if (live.has(endpoint.id)) return passthrough();
      const state = getMockState(endpoint.id);
      const envelope = envelopeFor(endpoint.id, state);
      const ms = latency();
      if (ms > 0) await delay(ms);
      if (!envelope) {
        return HttpResponse.json(
          {
            type: 'about:blank',
            title: 'Mock fixture missing',
            status: 500,
            code: 'internal',
            detail: `No fixture for ${endpoint.id}/${state}`,
            instance: endpoint.mswPath,
            requestId: 'mock',
          },
          { status: 500 },
        );
      }
      return envelopeToResponse(envelope);
    });
  });
}
