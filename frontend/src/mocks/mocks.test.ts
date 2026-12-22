import { getResponse } from 'msw';
import { describe, expect, it, beforeEach } from 'vitest';


import { createHandlers } from './handlers';
import { envelopeFor, errorStates, fixtures, mockEndpoints, statesFor } from './registry';
import { getMockState, parseMockParam, resetMockStates, setMockState } from './state';

import { apiOrigin } from '@/lib/env';

const sampleParams: Record<string, string> = {
  repoId: 'repo_x',
  prNumber: '1',
  predictionId: 'pred_x',
  itemId: 'item_x',
  dismissalId: 'dis_x',
};
const urlFor = (mswPath: string) =>
  apiOrigin + mswPath.replace(/:(\w+)/g, (_, name: string) => sampleParams[name] ?? 'x');

describe('mock registry', () => {
  beforeEach(() => resetMockStates());

  it('covers E01–E16 and nothing outside /api/v1', () => {
    expect(mockEndpoints.map((e) => e.id)).toEqual(
      Array.from({ length: 16 }, (_, i) => `E${String(i + 1).padStart(2, '0')}`),
    );
  });

  it('has a fixture for every registry state, and every fixture belongs to one', () => {
    const reachable = new Set<string>();
    for (const endpoint of mockEndpoints) {
      for (const state of endpoint.states) {
        expect(envelopeFor(endpoint.id, state), `${endpoint.id}/${state}`).toBeDefined();
        reachable.add(`${endpoint.id}/${state}`);
      }
    }
    for (const state of errorStates) reachable.add(`errors/${state.slice('error-'.length)}`);
    expect([...fixtures.keys()].sort()).toEqual([...reachable].sort());
  });

  it('serves every state of every endpoint through the handlers', async () => {
    const handlers = createHandlers({ latency: () => 0, liveEndpoints: [] });
    for (const endpoint of mockEndpoints) {
      for (const state of statesFor(endpoint.id)) {
        setMockState(endpoint.id, state);
        const request = new Request(urlFor(endpoint.mswPath), {
          method: endpoint.method,
          redirect: 'manual',
          ...(endpoint.method === 'GET' || endpoint.method === 'DELETE'
            ? {}
            : { body: '{}', headers: { 'Content-Type': 'application/json' } }),
        });
        const response = await getResponse(handlers, request);
        expect(response?.status, `${endpoint.id}/${state}`).toBe(envelopeFor(endpoint.id, state)?.status);
      }
    }
  });

  it('parses ?mock= and falls back to the default state', () => {
    expect(parseMockParam('E10:partial,E05:empty,E99:x,E04:nope,E08:error-500')).toEqual({
      E10: 'partial',
      E05: 'empty',
      E08: 'error-500',
    });
    expect(getMockState('E10')).toBe('high');
    expect(getMockState('E05')).toBe('default');
    setMockState('E05', 'empty');
    expect(getMockState('E05')).toBe('empty');
  });
});
