// API_SERVE_MOCKS=true: serve each endpoint's `default` (or first) contract mock, validated at startup.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

import { validateMock, type EndpointDef, type MockEnvelope } from '@ahal/contracts';

const require = createRequire(import.meta.url);

export const mockStateFor = (e: EndpointDef): string | undefined =>
  e.mockStates.includes('default') ? 'default' : e.mockStates[0];

/** Reads and validates the served mock for every endpoint that has one. Throws on any invalid fixture. */
export function loadServedMocks(endpoints: readonly EndpointDef[]): Map<string, MockEnvelope> {
  const served = new Map<string, MockEnvelope>();
  for (const e of endpoints) {
    const state = mockStateFor(e);
    if (!state) continue;
    const file = require.resolve(`@ahal/contracts/mocks/${e.id}/${state}.json`);
    const result = validateMock(e, JSON.parse(readFileSync(file, 'utf8')));
    if (!result.ok)
      throw new Error(`mock ${e.id}/${state}.json is invalid: ${result.errors.join('; ')}`);
    served.set(e.id, result.envelope);
  }
  return served;
}
