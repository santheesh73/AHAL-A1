import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { MOCKS_DIR } from '../scripts/lib/paths.js';

export type Envelope<T = unknown> = { status: number; headers?: Record<string, string>; body: T };

export const loadMock = <T = unknown>(endpointId: string, state: string): Envelope<T> =>
  JSON.parse(readFileSync(join(MOCKS_DIR, endpointId, `${state}.json`), 'utf8')) as Envelope<T>;

export const listMockFiles = (): { endpointId: string; state: string }[] =>
  readdirSync(MOCKS_DIR, { withFileTypes: true })
    .filter((d) => d.isDirectory() && d.name !== 'errors')
    .flatMap((d) =>
      readdirSync(join(MOCKS_DIR, d.name))
        .filter((f) => f.endsWith('.json'))
        .map((f) => ({ endpointId: d.name, state: f.slice(0, -5) })),
    );
