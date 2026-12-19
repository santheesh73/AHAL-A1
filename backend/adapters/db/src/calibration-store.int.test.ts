// B10 calibration runs against Postgres 16: publish is validated and idempotent, one active row per scope and key, and
// a repository resolves its own weights before the pooled ones.
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  activateCalibration,
  activeWeights,
  createDb,
  listCalibrations,
  migrate,
  publishCalibration,
  type DbClient,
} from './index.js';

const TERMS = {
  fan_in: 0.5,
  depth: 0.2,
  public_surface: 0.9,
  test_gap: 0.4,
  history: 1.1,
  uncertainty: 0,
  size: 0.3,
};
const bins = [{ lower: 0, upper: 1, n: 80, meanPredicted: 0.4, observed: 0.42 }];
const entry = (over: Record<string, unknown>) => ({
  scope: 'pooled',
  repo: null,
  version: 'pooled-aaaaaaaa',
  intercept: -1.5,
  terms: TERMS,
  calibrated: true,
  ece: 0.03,
  eceInterval: [0.01, 0.06],
  reliability: bins,
  n: { fit: 200, evaluation: 80 },
  positives: { fit: 70, evaluation: 30 },
  ...over,
});
const file = (weights: unknown[], sha = 'a'.repeat(64)) => ({
  v: 1,
  input: { rows: 280, sha256: sha },
  weights,
});
const repoKey = (name: string) => (name.includes('/') ? name : `${name}/${name}`);

describe('calibration store', () => {
  let container: StartedPostgreSqlContainer | undefined;
  let client: DbClient;

  beforeAll(async () => {
    container = await new PostgreSqlContainer('postgres:16-alpine').start();
    client = createDb(container.getConnectionUri(), { max: 2 });
    await migrate(client);
  });

  afterAll(async () => {
    await client?.close();
    await container?.stop();
  });

  it('resolves nothing before anything is published', async () => {
    expect(await activeWeights(client, 'trpc/trpc')).toBeNull();
  });

  it('rejects a malformed file and writes nothing', async () => {
    await expect(
      publishCalibration(client, file([entry({ terms: { fan_in: 1 } })]), {
        repoKey,
        activate: true,
      }),
    ).rejects.toThrow();
    await expect(
      publishCalibration(client, file([entry({ scope: 'repo', repo: null })]), {
        repoKey,
        activate: true,
      }),
    ).rejects.toThrow(/scope repo/);
    expect(await listCalibrations(client)).toEqual([]);
  });

  it('refuses negative term weights and a version republished with different weights', async () => {
    await expect(
      publishCalibration(
        client,
        file([entry({ version: 'neg', terms: { ...TERMS, size: -0.1 } })]),
        {
          repoKey,
          activate: false,
        },
      ),
    ).rejects.toThrow();
    await publishCalibration(client, file([entry({ version: 'dup' })]), {
      repoKey,
      activate: false,
    });
    await expect(
      publishCalibration(client, file([entry({ version: 'dup', intercept: -1.4 })]), {
        repoKey,
        activate: false,
      }),
    ).rejects.toThrow(/different weights/);
    // Too few held-out rows: not calibrated even with a low ECE and calibrated: true in the file.
    await publishCalibration(
      client,
      file([entry({ version: 'few', n: { fit: 200, evaluation: 20 } })]),
      { repoKey, activate: false },
    );
    const runs = await listCalibrations(client);
    expect(runs.find((r) => r.version === 'few')?.calibrated).toBe(false);
    await client.pool.query("DELETE FROM calibration_runs WHERE version IN ('dup', 'few')");
  });

  it('publishes idempotently and only activates on request', async () => {
    const doc = file([
      entry({}),
      entry({ scope: 'repo', repo: 'trpc', version: 'repo-trpc-aaaaaaaa', ece: 0.08 }),
    ]);
    const first = await publishCalibration(client, doc, { repoKey, activate: false });
    expect(first.inserted).toEqual(['pooled-aaaaaaaa', 'repo-trpc-aaaaaaaa']);
    const again = await publishCalibration(client, doc, { repoKey, activate: false });
    expect(again).toEqual({
      inserted: [],
      existing: ['pooled-aaaaaaaa', 'repo-trpc-aaaaaaaa'],
      activated: [],
      notActivated: [],
    });
    expect(await activeWeights(client, 'trpc/trpc')).toBeNull();

    const runs = await listCalibrations(client);
    const repo = runs.find((r) => r.scope === 'repo');
    expect(repo?.repoKey).toBe('trpc/trpc');
    // ECE above the target: not calibrated, whatever the file said.
    expect(repo?.calibrated).toBe(false);
    expect(runs.find((r) => r.scope === 'pooled')?.calibrated).toBe(true);
  });

  it('prefers the repository row, falls back to pooled, keeps one active row per key', async () => {
    await activateCalibration(client, 'pooled-aaaaaaaa');
    expect(await activeWeights(client, 'trpc/trpc')).toEqual({
      version: 'pooled-aaaaaaaa',
      calibrated: true,
      intercept: -1.5,
      terms: TERMS,
    });
    // Uncalibrated weights are not activated by accident.
    await expect(activateCalibration(client, 'repo-trpc-aaaaaaaa')).rejects.toThrow(
      /not calibrated/,
    );
    // An active but uncalibrated repository row loses to the calibrated pooled one.
    await activateCalibration(client, 'repo-trpc-aaaaaaaa', { allowUncalibrated: true });
    expect((await activeWeights(client, 'trpc/trpc'))?.version).toBe('pooled-aaaaaaaa');
    // A calibrated repository row wins, whatever the case of the name.
    await publishCalibration(
      client,
      file(
        [entry({ scope: 'repo', repo: 'TRPC/trpc', version: 'repo-trpc-cccccccc' })],
        'c'.repeat(64),
      ),
      { repoKey, activate: true },
    );
    expect((await activeWeights(client, 'TRPC/trpc'))?.version).toBe('repo-trpc-cccccccc');
    expect((await activeWeights(client, 'trpc/TRPC'))?.version).toBe('repo-trpc-cccccccc');
    expect((await activeWeights(client, 'other/repo'))?.version).toBe('pooled-aaaaaaaa');

    await publishCalibration(
      client,
      file([entry({ version: 'pooled-bbbbbbbb' })], 'b'.repeat(64)),
      {
        repoKey,
        activate: true,
      },
    );
    expect((await activeWeights(client, 'other/repo'))?.version).toBe('pooled-bbbbbbbb');
    const active = (await listCalibrations(client)).filter((r) => r.active).map((r) => r.version);
    expect(active.sort()).toEqual(['pooled-bbbbbbbb', 'repo-trpc-cccccccc']);
    await expect(activateCalibration(client, 'nope')).rejects.toThrow(/unknown/);
  });

  it('publish --activate skips uncalibrated entries unless allowed', async () => {
    const doc = file(
      [
        entry({ version: 'pooled-dddddddd', ece: 0.2 }),
        entry({ scope: 'repo', repo: 'acme/x', version: 'repo-x-dddddddd' }),
      ],
      'd'.repeat(64),
    );
    const r = await publishCalibration(client, doc, { repoKey, activate: true });
    expect(r.activated).toEqual(['repo-x-dddddddd']);
    expect(r.notActivated).toEqual(['pooled-dddddddd']);
    expect((await activeWeights(client, 'other/repo'))?.version).toBe('pooled-bbbbbbbb');
    const forced = await publishCalibration(client, doc, {
      repoKey,
      activate: true,
      allowUncalibrated: true,
    });
    expect(forced.activated).toEqual(['pooled-dddddddd', 'repo-x-dddddddd']);
    // Forced: it replaces the calibrated pooled row (one active row per scope), and says it is uncalibrated.
    expect(await activeWeights(client, 'other/repo')).toMatchObject({
      version: 'pooled-dddddddd',
      calibrated: false,
    });
  });
});
