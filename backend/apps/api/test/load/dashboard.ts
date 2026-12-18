// `pnpm --filter @ahal/api load:dashboard [-- --vus 50 --duration 5m --out dir]`
// B9 dashboard API load (NFR-06, inferred: p95 ≤ 500 ms, errors < 1 %). The real API handlers on a real port with
// Postgres 16 (the seeded mock world), the Redis permission cache (as in production, src/server.ts) and the fake GitHub
// OAuth/API server (mock-world access). One session per VU is logged in through E01 → E02 over HTTP; k6 (Docker image
// grafana/k6, evaluation/load/dashboard.js) then walks E04–E15. Writes <out>/<date>-dashboard.{json,md}.
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { cpus, tmpdir, totalmem } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { RedisContainer } from '@testcontainers/redis';

import { createDb, migrate } from '@ahal/db';
import { seedMockWorld } from '@ahal/db/mock-world';
import { createGitHubUserClient } from '@ahal/github';
import { createRedisConnection } from '@ahal/queues';

import { createTokenCipher } from '../../src/auth/crypto.js';
import { redisPermissionCache } from '../../src/auth/visibility.js';
import { startFakeGitHubOAuth } from '../fake-github-oauth.js';
import { buildTestApp, testEnv } from '../helpers.js';
import { MOCK_LOGIN, useMockWorld } from '../mock-world-github.js';

const K6_IMAGE = 'grafana/k6:0.57.0';
const CLIENT = { id: 'Iv1.loadclient', secret: 'load-client-secret' };

const { values } = parseArgs({
  options: {
    vus: { type: 'string', default: '50' },
    duration: { type: 'string', default: '5m' },
    out: { type: 'string', default: '../../../evaluation/reports/load' },
  },
});
const VUS = Number(values.vus);
const log = (s: string) => process.stderr.write(`${s}\n`);

const root = mkdtempSync(join(tmpdir(), 'ahal-load-dash-'));
const data = join(root, 'data');
const k6Out = join(root, 'k6');
mkdirSync(data);
mkdirSync(k6Out, { mode: 0o777 });

const [pg, redisC] = await Promise.all([
  new PostgreSqlContainer('postgres:16-alpine').start(),
  new RedisContainer('redis:7-alpine').start(),
]);
const db = createDb(pg.getConnectionUri());
const redis = createRedisConnection(redisC.getConnectionUrl());
const github = await startFakeGitHubOAuth({ clientId: CLIENT.id, clientSecret: CLIENT.secret });
try {
  await migrate(db);
  await seedMockWorld(db);
  useMockWorld(github);
  const app = await buildTestApp({
    env: {
      DATABASE_URL: pg.getConnectionUri(),
      REDIS_URL: redisC.getConnectionUrl(),
      GITHUB_CLIENT_ID: CLIENT.id,
      GITHUB_CLIENT_SECRET: CLIENT.secret,
      GITHUB_OAUTH_URL: github.url,
      GITHUB_API_URL: github.url,
    },
    dashboard: {
      db,
      github: createGitHubUserClient({
        clientId: CLIENT.id,
        clientSecret: CLIENT.secret,
        oauthUrl: github.url,
        apiUrl: github.url,
      }),
      cache: redisPermissionCache(redis),
      cipher: createTokenCipher(testEnv.SESSION_SECRET),
      now: () => new Date(),
      webOrigin: testEnv.WEB_ORIGIN,
    },
  });
  const apiUrl = await app.listen({ port: 0, host: '127.0.0.1' });

  // One real session per VU (E01 → E02 over HTTP).
  const cookiesOf = (res: Response) =>
    res.headers
      .getSetCookie()
      .map((c) => c.split(';')[0]!)
      .filter((c) => !c.endsWith('='))
      .join('; ');
  const sessions: string[] = [];
  for (let i = 0; i < VUS; i++) {
    const start = await fetch(`${apiUrl}/api/v1/auth/github/login?returnTo=%2Frepos`, {
      redirect: 'manual',
    });
    const state = new URL(start.headers.get('location')!).searchParams.get('state')!;
    const done = await fetch(
      `${apiUrl}/api/v1/auth/github/callback?code=${github.issueCode(MOCK_LOGIN)}&state=${state}`,
      { redirect: 'manual', headers: { cookie: cookiesOf(start) } },
    );
    if (done.status !== 302) throw new Error(`login ${i} failed: ${done.status}`);
    sessions.push(cookiesOf(done));
  }
  writeFileSync(join(data, 'sessions.json'), JSON.stringify(sessions));
  log(`API on ${apiUrl}; ${sessions.length} sessions; running k6 (${VUS} VUs, ${values.duration})`);

  const code = await new Promise<number>((done, fail) => {
    const p = spawn(
      'docker',
      [
        'run',
        '--rm',
        '--network',
        'host',
        '--user',
        `${process.getuid?.() ?? 0}`,
        '-v',
        `${resolve('../../../evaluation/load')}:/load:ro`,
        '-v',
        `${data}:/load-data:ro`,
        '-v',
        `${k6Out}:/out`,
        '-e',
        `API_URL=${apiUrl}`,
        '-e',
        'SESSIONS=/load-data/sessions.json',
        '-e',
        `VUS=${VUS}`,
        '-e',
        `DURATION=${values.duration}`,
        K6_IMAGE,
        'run',
        '--quiet',
        '/load/dashboard.js',
      ],
      { stdio: ['ignore', 'inherit', 'inherit'] },
    );
    p.on('error', fail);
    p.on('exit', (c) => done(c ?? 1));
  });
  await app.close();

  type Trend = { values: Record<string, number> };
  const k6 = JSON.parse(readFileSync(join(k6Out, 'dashboard-summary.json'), 'utf8')) as {
    metrics: Record<string, Trend & { thresholds?: Record<string, { ok: boolean }> }>;
  };
  const m = k6.metrics;
  const all = m['http_req_duration{kind:api}']!.values;
  const failed = m['http_req_failed{kind:api}']!.values.rate!;
  const endpoints = Object.entries(m)
    .filter(([k]) => k.startsWith('http_req_duration{endpoint:'))
    .map(([k, v]) => ({ endpoint: /endpoint:(\w+)/.exec(k)![1]!, values: v.values }))
    .sort((a, b) => a.endpoint.localeCompare(b.endpoint));
  const date = new Date().toISOString().slice(0, 10);
  const summary = {
    date,
    host: { cpus: cpus().length, memGiB: Math.round(totalmem() / 2 ** 30) },
    config: { vus: VUS, duration: values.duration, pacing: '1 request per VU per second' },
    k6ExitCode: code,
    requests: m.http_reqs!.values.count,
    ratePerSec: m.http_reqs!.values.rate ?? 0,
    latencyMs: all,
    errorRate: failed,
    endpoints,
  };
  const outDir = resolve(values.out);
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, `${date}-dashboard.json`), `${JSON.stringify(summary, null, 2)}\n`);
  const ms = (x: number | undefined) => `${(x ?? NaN).toFixed(1)} ms`;
  const pass = (ok: boolean) => (ok ? 'met' : '**not met**');
  writeFileSync(
    join(outDir, `${date}-dashboard.md`),
    [
      `# B9 dashboard API load run (${date})`,
      '',
      'Generated by `pnpm --filter @ahal/api load:dashboard`. The real API handlers on a real port, Postgres 16 with the seeded mock world, the Redis permission cache and a fake GitHub API; k6 (`evaluation/load/dashboard.js`) walks E04–E15 with one logged-in session per VU.',
      '',
      `**Limits.** One host (${summary.host.cpus} CPUs, ${summary.host.memGiB} GiB) runs k6, the API, Postgres and Redis; the data is the mock world (2 repositories), not a large tenant. Thresholds are NFR-06 as inferred (confirm against the PRD).`,
      '',
      `- ${VUS} VUs for ${values.duration}, 1 request per VU per second: ${summary.requests} requests (${summary.ratePerSec.toFixed(1)}/s).`,
      `- **All endpoints: p50 ${ms(all.med)}, p95 ${ms(all['p(95)'])}, p99 ${ms(all['p(99)'])}** (target p95 ≤ 500 ms: ${pass((all['p(95)'] ?? Infinity) <= 500)}); errors ${(failed * 100).toFixed(2)} % (target < 1 %: ${pass(failed < 0.01)}).`,
      '',
      '| Endpoint | p50 | p95 | p99 | max |',
      '| --- | ---: | ---: | ---: | ---: |',
      ...endpoints.map(
        (e) =>
          `| ${e.endpoint} | ${ms(e.values.med)} | ${ms(e.values['p(95)'])} | ${ms(e.values['p(99)'])} | ${ms(e.values.max)} |`,
      ),
      '',
    ].join('\n'),
  );
  log(`p95 ${ms(all['p(95)'])}, errors ${(failed * 100).toFixed(2)} % → ${outDir}`);
} finally {
  await github.close();
  redis.disconnect();
  await db.close();
  await Promise.allSettled([pg.stop(), redisC.stop()]);
  rmSync(root, { recursive: true, force: true });
}
