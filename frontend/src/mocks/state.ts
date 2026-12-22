import { mockEndpointById, statesFor } from './registry';

/** Active mock state per endpoint (spec §5.6): `?mock=E10:partial,E05:empty`, kept in sessionStorage. */

export const MOCK_STATE_STORAGE_KEY = 'ahal-mock-state';
export const MOCK_QUERY_PARAM = 'mock';

type StateMap = Record<string, string>;

let memory: StateMap = {};
const listeners = new Set<() => void>();

function storage(): Storage | null {
  try {
    return typeof sessionStorage === 'undefined' ? null : sessionStorage;
  } catch {
    return null;
  }
}

function read(): StateMap {
  const s = storage();
  if (!s) return memory;
  try {
    const raw = s.getItem(MOCK_STATE_STORAGE_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    return typeof parsed === 'object' && parsed !== null ? (parsed as StateMap) : {};
  } catch {
    return {};
  }
}

function write(map: StateMap): void {
  memory = map;
  const s = storage();
  try {
    s?.setItem(MOCK_STATE_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Storage full or blocked: the in-memory copy still applies for this page.
  }
  listeners.forEach((l) => l());
}

/** Parses `E10:partial,E05:empty`. Unknown endpoints or states are dropped. */
export function parseMockParam(value: string): StateMap {
  const out: StateMap = {};
  for (const pair of value.split(',')) {
    const [id, state] = pair.split(':').map((s) => s.trim());
    if (id && state && mockEndpointById.has(id) && statesFor(id).includes(state)) out[id] = state;
  }
  return out;
}

/** Applies `?mock=` from the current URL, then removes it from the address bar. */
export function applyMockParamFromUrl(): void {
  if (typeof window === 'undefined') return;
  const url = new URL(window.location.href);
  const value = url.searchParams.get(MOCK_QUERY_PARAM);
  if (value === null) return;
  write({ ...read(), ...parseMockParam(value) });
  url.searchParams.delete(MOCK_QUERY_PARAM);
  window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);
}

export function getMockState(endpointId: string): string {
  const chosen = read()[endpointId];
  if (chosen && statesFor(endpointId).includes(chosen)) return chosen;
  return mockEndpointById.get(endpointId)?.defaultState ?? 'default';
}

export function getMockStates(): StateMap {
  return { ...read() };
}

export function setMockState(endpointId: string, state: string): void {
  const next = { ...read() };
  const endpoint = mockEndpointById.get(endpointId);
  if (endpoint && state === endpoint.defaultState) delete next[endpointId];
  else next[endpointId] = state;
  write(next);
}

export function resetMockStates(): void {
  write({});
}

export function subscribeMockState(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
