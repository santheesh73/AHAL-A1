import type { EndpointDef, MockEnvelope } from '@ahal/contracts';
import endpointsJson from '@ahal/contracts/generated/endpoints.json';

/**
 * Registry-driven mocks (spec §5.6). Endpoints come from the contract's generated registry and
 * fixtures from shared/contracts/mocks; nothing here lists an endpoint or a state by hand.
 */

type RegistryEntry = Pick<EndpointDef, 'id' | 'method' | 'path'> & {
  fullPath: string;
  mockStates: string[];
};

export interface MockEndpoint {
  id: string;
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE' | 'PUT';
  /** Contract path with `{param}` (e.g. `/repos/{repoId}`). */
  path: string;
  /** MSW path under the API origin, `{param}` → `:param` (e.g. `/api/v1/repos/:repoId`). */
  mswPath: string;
  /** Fixture states, in registry order. */
  states: string[];
  defaultState: string;
}

const API_PREFIX = '/api/v1/';

export const mockEndpoints: MockEndpoint[] = (endpointsJson as RegistryEntry[])
  .filter((e) => e.fullPath.startsWith(API_PREFIX))
  .map((e) => ({
    id: e.id,
    method: e.method,
    path: e.path,
    mswPath: e.fullPath.replace(/\{(\w+)\}/g, ':$1'),
    states: e.mockStates,
    defaultState: e.mockStates.includes('default') ? 'default' : (e.mockStates[0] ?? 'default'),
  }));

export const mockEndpointById = new Map(mockEndpoints.map((e) => [e.id, e]));

const fixtureModules = import.meta.glob<MockEnvelope>('../../../shared/contracts/mocks/**/*.json', {
  eager: true,
  import: 'default',
});

/** `E10/partial` or `errors/404` → envelope. */
export const fixtures = new Map<string, MockEnvelope>(
  Object.entries(fixtureModules).map(([file, envelope]) => {
    const match = /mocks\/([^/]+)\/([^/]+)\.json$/.exec(file);
    return [match ? `${match[1]}/${match[2]}` : file, envelope];
  }),
);

/** Shared error fixtures, as states named `error-<status>`. */
export const errorStates: string[] = [...fixtures.keys()]
  .filter((k) => k.startsWith('errors/'))
  .map((k) => `error-${k.slice('errors/'.length)}`)
  .sort();

/** Every state the Mock panel offers for an endpoint: its fixtures, then the shared errors. */
export function statesFor(endpointId: string): string[] {
  const endpoint = mockEndpointById.get(endpointId);
  return endpoint ? [...endpoint.states, ...errorStates] : [];
}

export function envelopeFor(endpointId: string, state: string): MockEnvelope | undefined {
  if (state.startsWith('error-')) return fixtures.get(`errors/${state.slice('error-'.length)}`);
  return fixtures.get(`${endpointId}/${state}`);
}
