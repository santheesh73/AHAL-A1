import { describe, expect, it } from 'vitest';

import { validateAllMocks } from '../scripts/lib/mocks.js';
import {
  endpointById,
  ERROR_MOCK_STATUSES,
  validateErrorMock,
  validateMock,
  type EndpointId,
} from '../src/index.js';

import { listMockFiles, loadMock } from './helpers.js';

describe('mock fixtures', () => {
  it('the full suite has no problems (presence, registration, validity, generator drift)', () => {
    expect(validateAllMocks()).toEqual([]);
  });

  it.each(listMockFiles())(
    '$endpointId/$state.json validates against its response schema',
    ({ endpointId, state }) => {
      const endpoint = endpointById[endpointId as EndpointId];
      expect(endpoint, `unknown endpoint ${endpointId}`).toBeDefined();
      const result = validateMock(endpoint, loadMock(endpointId, state));
      expect(result.ok ? [] : result.errors).toEqual([]);
    },
  );

  it.each([...ERROR_MOCK_STATUSES])('errors/%i.json is a valid ProblemDetails', (status) => {
    const result = validateErrorMock(status, loadMock('errors', String(status)));
    expect(result.ok ? [] : result.errors).toEqual([]);
  });

  it('rejects a body that breaks the schema', () => {
    const env = loadMock<{ risk: { terms: unknown[] } }>('E10', 'high');
    env.body.risk.terms.reverse();
    const result = validateMock(endpointById.E10, env);
    expect(result.ok).toBe(false);
  });

  it('rejects an undocumented status and a body on a bodiless status', () => {
    expect(validateMock(endpointById.E05, { status: 418, body: {} }).ok).toBe(false);
    expect(validateMock(endpointById.E13, { status: 204, body: {} }).ok).toBe(false);
    expect(validateMock(endpointById.E13, { status: 204 }).ok).toBe(true);
  });

  it('rejects unknown envelope keys', () => {
    expect(validateMock(endpointById.E13, { status: 204, delay: 300 }).ok).toBe(false);
  });
});
