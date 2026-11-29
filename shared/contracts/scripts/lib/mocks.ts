// Mock fixture discovery and validation against the endpoint registry.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  endpoints,
  ERROR_MOCK_STATUSES,
  validateErrorMock,
  validateMock,
} from '../../src/index.js';
import { renderGraphFixtures } from '../gen-graph-fixtures.js';

import { MOCKS_DIR } from './paths.js';

const readJson = (file: string): unknown => JSON.parse(readFileSync(file, 'utf8'));

/** Returns a list of problems; empty means every fixture is present, registered and valid. */
export function validateAllMocks(mocksDir = MOCKS_DIR): string[] {
  const problems: string[] = [];
  const registered = new Set(endpoints.map((e) => e.id as string));

  for (const e of endpoints) {
    const dir = join(mocksDir, e.id);
    const files = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.json')) : [];
    const states = new Set(files.map((f) => f.slice(0, -'.json'.length)));
    for (const state of e.mockStates) {
      if (!states.has(state))
        problems.push(`${e.id}: registry state "${state}" has no file mocks/${e.id}/${state}.json`);
    }
    for (const state of states) {
      if (!(e.mockStates as readonly string[]).includes(state)) {
        problems.push(`${e.id}: mocks/${e.id}/${state}.json is not a registered mock state`);
        continue;
      }
      const result = validateMock(e, readJson(join(dir, `${state}.json`)));
      if (!result.ok) problems.push(...result.errors.map((m) => `${e.id}/${state}.json: ${m}`));
    }
  }

  for (const entry of readdirSync(mocksDir, { withFileTypes: true })) {
    if (entry.isDirectory() && entry.name !== 'errors' && !registered.has(entry.name))
      problems.push(`mocks/${entry.name}/ does not match any endpoint in the registry`);
    if (entry.isFile())
      problems.push(`mocks/${entry.name} must live in mocks/<endpointId>/ or mocks/errors/`);
  }

  const errorsDir = join(mocksDir, 'errors');
  const errorFiles = existsSync(errorsDir) ? readdirSync(errorsDir) : [];
  const expected = new Set(ERROR_MOCK_STATUSES.map((s) => `${s}.json`));
  for (const s of ERROR_MOCK_STATUSES) {
    const file = join(errorsDir, `${s}.json`);
    if (!existsSync(file)) {
      problems.push(`errors: missing mocks/errors/${s}.json`);
      continue;
    }
    const result = validateErrorMock(s, readJson(file));
    if (!result.ok) problems.push(...result.errors.map((m) => `errors/${s}.json: ${m}`));
  }
  for (const f of errorFiles)
    if (!expected.has(f)) problems.push(`errors: mocks/errors/${f} is not in ERROR_MOCK_STATUSES`);

  // Generated graph fixtures must match their seeded generator byte for byte.
  for (const [state, text] of Object.entries(renderGraphFixtures())) {
    const file = join(mocksDir, 'E11', `${state}.json`);
    if (existsSync(file) && readFileSync(file, 'utf8') !== text)
      problems.push(
        `E11/${state}.json is stale; run pnpm --filter @ahal/contracts gen:graph-fixtures`,
      );
  }
  return problems;
}
