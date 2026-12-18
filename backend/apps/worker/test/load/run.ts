// `pnpm --filter @ahal/worker load [-- --phase 5m --base-per-min 14 --burst-factor 10 --concurrency 4 --out dir]`
// B9 webhook load test (NFR-01). The real API and workers (the B6 E2E harness: Postgres 16, Redis 7, git, a fake
// GitHub) analyse a generated TypeScript repository (--modules × 20 files, 120 mined commits; SCIP on unless --no-scip) with 50 open PRs, each a chain of
// heads. k6 (Docker image grafana/k6, evaluation/load/webhooks.js) sends signed pull_request.synchronize deliveries at
// the 20,000-a-day base rate with two bursts at 10×, superseding pushes and duplicate deliveries.
// Latency per analysed head = its check run completed (fake GitHub's clock) − its webhook ACK (k6's JSON output), on
// the same host clock. Writes <out>/<date>.json and <out>/<date>.md.
// Limits (stated in the report): one host, a synthetic repository, a fake GitHub; staging confirms.
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { cpus, tmpdir, totalmem } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

import { pullRequestIdOf } from '@ahal/contracts';
import { withTenant } from '@ahal/db';
import { createQueue } from '@ahal/queues';

import { INSTALLATION_ID, git, startHarness, type HarnessRepo } from '../e2e/harness.js';

const K6_IMAGE = 'grafana/k6:0.57.0';
const WEBHOOK_SECRET = 'e2e-webhook-secret';

const { values } = parseArgs({
  options: {
    phase: { type: 'string', default: '5m' },
    'base-per-min': { type: 'string', default: '14' },
    'burst-factor': { type: 'string', default: '10' },
    concurrency: { type: 'string', default: '4' },
    prs: { type: 'string', default: '50' },
    modules: { type: 'string', default: '50' },
    'no-scip': { type: 'boolean', default: false },
    out: { type: 'string', default: '../../../evaluation/reports/load' },
  },
});
const PRS = Number(values.prs);
const BASE_PER_MIN = Number(values['base-per-min']);
const BURST_FACTOR = Number(values['burst-factor']);
const CONCURRENCY = Number(values.concurrency);
const phaseMs = (() => {
  const m = /^(\d+)(s|m)$/.exec(values.phase);
  if (!m) throw new Error('--phase like 5m or 90s');
  return Number(m[1]) * (m[2] === 'm' ? 60_000 : 1_000);
})();
const log = (s: string) => process.stderr.write(`${s}\n`);

// ── Synthetic repository (git fast-import: deterministic, fast) ─────────────────────────────────────────────────
const MODULES = Number(values.modules);
const SCIP = !values['no-scip'];
const FILES_PER_MODULE = 20;
const MAIN_COMMITS = 120;

/** Deterministic PRNG (mulberry32). */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const fileName = (m: number, f: number) => `src/mod${m}/file${f}.ts`;
const fnName = (m: number, f: number) => `fn_${m}_${f}`;
/** Each file imports two earlier files (a DAG) and calls them; `v` is the edit counter. */
function fileText(m: number, f: number, v: number): string {
  const deps: [number, number][] = [];
  const idx = m * FILES_PER_MODULE + f;
  for (const d of [idx - 1, Math.floor(idx / 2) - 1])
    if (d >= 0 && !deps.some(([a, b]) => a * FILES_PER_MODULE + b === d))
      deps.push([Math.floor(d / FILES_PER_MODULE), d % FILES_PER_MODULE]);
  const imports = deps.map(([dm, df]) =>
    dm === m
      ? `import { ${fnName(dm, df)} } from './file${df}';`
      : `import { ${fnName(dm, df)} } from '../mod${dm}/file${df}';`,
  );
  const calls = deps.map(([dm, df]) => `${fnName(dm, df)}(x)`).join(' + ') || '0';
  return [
    ...imports,
    '',
    `export function ${fnName(m, f)}(x: number): number {`,
    `  const edit = ${v};`,
    `  return ${calls} + edit;`,
    '}',
    '',
  ].join('\n');
}

function buildRepo(upstream: string, headsPerPr: number) {
  const random = rng(20261210);
  const version = new Map<string, number>();
  const lines: string[] = [];
  let mark = 0;
  let time = 1_760_000_000;
  const data = (s: string) => `data ${Buffer.byteLength(s)}\n${s}\n`;
  const commit = (ref: string, from: number | null, msg: string, files: [number, number][]) => {
    mark++;
    time += 3_600;
    lines.push(
      `commit ${ref}`,
      `mark :${mark}`,
      `committer Load <load@example.invalid> ${time} +0000`,
    );
    lines.push(data(msg).trimEnd());
    if (from !== null) lines.push(`from :${from}`);
    if (from === null)
      for (const [path, text] of [
        ['package.json', '{ "name": "load-synthetic", "private": true, "type": "module" }\n'],
        [
          'tsconfig.json',
          '{ "compilerOptions": { "strict": true, "module": "esnext", "moduleResolution": "bundler", "noEmit": true }, "include": ["src"] }\n',
        ],
      ] as const)
        lines.push(`M 100644 inline ${path}`, data(text).trimEnd());
    for (const [m, f] of files) {
      const key = `${ref}:${m}:${f}`;
      const v = (version.get(key) ?? 0) + 1;
      version.set(key, v);
      lines.push(`M 100644 inline ${fileName(m, f)}`, data(fileText(m, f, v)).trimEnd());
    }
    lines.push('');
    return mark;
  };
  const all: [number, number][] = [];
  for (let m = 0; m < MODULES; m++) for (let f = 0; f < FILES_PER_MODULE; f++) all.push([m, f]);
  const pick = (n: number) =>
    Array.from({ length: n }, () => all[Math.floor(random() * all.length)]!).filter(
      (x, i, a) => a.findIndex((y) => y[0] === x[0] && y[1] === x[1]) === i,
    );

  let tip = commit('refs/heads/main', null, 'chore: initial import', all);
  for (let i = 1; i < MAIN_COMMITS; i++) {
    const msg = i % 5 === 0 ? `fix: correct edge case ${i}` : `feat: change ${i}`;
    tip = commit('refs/heads/main', tip, msg, pick(1 + Math.floor(random() * 3)));
  }
  const baseMark = tip;
  const prs: { number: number; marks: number[] }[] = [];
  for (let n = 1; n <= PRS; n++) {
    const marks: number[] = [];
    let from = baseMark;
    for (let k = 0; k < headsPerPr; k++) {
      // Same version counter per PR branch: each push edits 1–4 files of the PR's area.
      from = commit(
        `refs/pull/${n}/head`,
        from,
        `wip ${n}.${k}`,
        pick(1 + Math.floor(random() * 4)),
      );
      marks.push(from);
    }
    prs.push({ number: n, marks });
  }
  git(upstream, 'init', '--quiet', '--bare');
  execFileSync('git', ['fast-import', '--quiet', `--export-marks=${upstream}/marks`], {
    cwd: upstream,
    input: lines.join('\n'),
    maxBuffer: 1 << 28,
  });
  git(upstream, 'symbolic-ref', 'HEAD', 'refs/heads/main');
  const marks = new Map(
    readFileSync(`${upstream}/marks`, 'utf8')
      .trim()
      .split('\n')
      .map((l) => {
        const [k, sha] = l.split(' ');
        return [Number(k!.slice(1)), sha!] as const;
      }),
  );
  return {
    base: marks.get(baseMark)!,
    prs: prs.map((p) => ({ number: p.number, heads: p.marks.map((m) => marks.get(m)!) })),
  };
}

// ── Run ─────────────────────────────────────────────────────────────────────────────────────────────────────────
const phases = [
  BASE_PER_MIN,
  BASE_PER_MIN * BURST_FACTOR,
  BASE_PER_MIN,
  BASE_PER_MIN * BURST_FACTOR,
  BASE_PER_MIN,
];
const expectedIterations = Math.ceil(phases.reduce((s, r) => s + (r * phaseMs) / 60_000, 0));
const headsPerPr = 2 * Math.ceil(expectedIterations / PRS) + 4;

const root = mkdtempSync(join(tmpdir(), 'ahal-load-'));
const upstream = join(root, 'upstream.git');
mkdirSync(upstream);
const t0 = Date.now();
const built = buildRepo(upstream, headsPerPr);
log(
  `repository: ${MODULES * FILES_PER_MODULE} files, ${MAIN_COMMITS} commits, ${PRS} PRs × ${headsPerPr} heads (${Date.now() - t0} ms)`,
);

const repo: HarnessRepo = {
  upstream,
  fullName: 'load/synthetic',
  githubRepoId: 9_100_001,
  defaultBranch: 'main',
};
const outDir = resolve(values.out);
mkdirSync(outDir, { recursive: true });
const data = join(root, 'data');
const k6Out = join(root, 'k6');
mkdirSync(data);
mkdirSync(k6Out, { mode: 0o777 });

const h = await startHarness({ repo, scip: SCIP, concurrency: CONCURRENCY });
try {
  let t = Date.now();
  await h.installAndBackfill(10 * 60_000);
  const backfillMs = Date.now() - t;
  log(`installed and backfilled in ${(backfillMs / 1000).toFixed(1)} s`);

  writeFileSync(
    join(data, 'plan.json'),
    JSON.stringify({
      repo: { githubRepoId: repo.githubRepoId, fullName: repo.fullName },
      installationId: INSTALLATION_ID,
      base: built.base,
      prs: built.prs,
    }),
  );

  // Queue depth, sampled every second while k6 runs.
  const queue = createQueue('analyze-pr', h.redis);
  let peakWaiting = 0;
  let peakActive = 0;
  // RSS of this process (API + workers): the parser leak found by this test showed up as steady growth.
  const mib = () => Math.round(process.memoryUsage().rss / 2 ** 20);
  const rss = { startMiB: mib(), peakMiB: mib(), endMiB: 0 };
  const sampler = setInterval(() => {
    rss.peakMiB = Math.max(rss.peakMiB, mib());
    void queue.getJobCounts('waiting', 'active', 'prioritized').then((c) => {
      peakWaiting = Math.max(peakWaiting, (c.waiting ?? 0) + (c.prioritized ?? 0));
      peakActive = Math.max(peakActive, c.active ?? 0);
    });
  }, 1_000);

  const loadLoopback = h.apiUrl.replace('localhost', '127.0.0.1');
  t = Date.now();
  const k6Code = await new Promise<number>((done, fail) => {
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
        `API_URL=${loadLoopback}`,
        '-e',
        `WEBHOOK_SECRET=${WEBHOOK_SECRET}`,
        '-e',
        'PLAN=/load-data/plan.json',
        '-e',
        `BASE_PER_MIN=${BASE_PER_MIN}`,
        '-e',
        `BURST_FACTOR=${BURST_FACTOR}`,
        '-e',
        `PHASE=${values.phase}`,
        K6_IMAGE,
        'run',
        '--quiet',
        '--out',
        'json=/out/points.json',
        '/load/webhooks.js',
      ],
      { stdio: ['ignore', 'inherit', 'inherit'] },
    );
    p.on('error', fail);
    p.on('exit', (code) => done(code ?? 1));
  });
  const sendMs = Date.now() - t;
  log(`k6 finished (exit ${k6Code}) in ${(sendMs / 1000).toFixed(0)} s; draining analyze-pr`);
  await h.drain('analyze-pr', 30 * 60_000);
  const drainedMs = Date.now() - t;
  clearInterval(sampler);
  rss.endMiB = mib();
  await queue.close();

  // ACK time per head: the first non-duplicate delivery's response time (k6 JSON points).
  const ackAt = new Map<string, number>();
  const ackMs: number[] = [];
  let deliveries = 0;
  let status5xx = 0;
  for (const line of readFileSync(join(k6Out, 'points.json'), 'utf8').split('\n')) {
    if (!line.includes('"Point"')) continue;
    const p = JSON.parse(line) as {
      metric: string;
      data: { time: string; value: number; tags: Record<string, string> };
    };
    if (p.data.tags.kind !== 'webhook') continue;
    if (p.metric === 'http_req_duration') {
      deliveries++;
      ackMs.push(p.data.value);
      if (Number(p.data.tags.status) >= 500) status5xx++;
      const head = p.data.tags.head!;
      if (p.data.tags.duplicate !== 'yes' || !ackAt.has(head))
        if (!ackAt.has(head)) ackAt.set(head, Date.parse(p.data.time));
    }
  }

  // Outcome per pushed head (analyses) and its check completion (fake GitHub).
  const statuses = await withTenant(h.db, h.tenant, (tx) =>
    tx.query<{ head_sha: string; status: string; total: number | null }>(
      `SELECT a.head_sha, a.status, (a.timings->>'totalMs')::float AS total FROM analyses a
       WHERE a.pr_id = ANY($1::text[])`,
      [built.prs.map((p) => pullRequestIdOf(repo.githubRepoId, p.number))],
    ),
  );
  const byHead = new Map(statuses.rows.map((r) => [r.head_sha, r]));
  const checkDone = new Map<string, number>();
  for (const c of h.gh.checkRuns)
    if (c.completedAt !== null && !checkDone.has(c.headSha))
      checkDone.set(c.headSha, c.completedAt);
  const latencies: number[] = [];
  const serverMs: number[] = [];
  const outcome: Record<string, number> = {};
  for (const [head, at] of ackAt) {
    const a = byHead.get(head);
    const status = a?.status ?? 'replaced_while_queued';
    outcome[status] = (outcome[status] ?? 0) + 1;
    if (a && ['completed', 'partial', 'over_budget'].includes(a.status)) {
      const done = checkDone.get(head);
      if (done !== undefined) latencies.push(done - at);
      if (a.total !== null) serverMs.push(a.total);
    }
  }
  const q = (xs: number[], p: number) => {
    const s = [...xs].sort((a, b) => a - b);
    return s.length ? s[Math.min(s.length - 1, Math.ceil(p * s.length) - 1)]! : NaN;
  };
  const analysed = latencies.length;
  const meanServerMs = serverMs.reduce((s, x) => s + x, 0) / Math.max(1, serverMs.length);
  // Sizing: 20,000 checks a day with business-hours bursts at BURST_FACTOR × the mean rate, 2× headroom.
  const peakPerSec = (20_000 / 86_400) * BURST_FACTOR;
  const slots = Math.ceil(peakPerSec * 2 * (meanServerMs / 1000));
  const summary = {
    date: new Date().toISOString().slice(0, 10),
    host: { cpus: cpus().length, memGiB: Math.round(totalmem() / 2 ** 30) },
    config: {
      prs: PRS,
      headsPerPr,
      basePerMin: BASE_PER_MIN,
      burstFactor: BURST_FACTOR,
      phase: values.phase,
      workerConcurrency: CONCURRENCY,
      scip: SCIP,
    },
    backfillMs,
    k6: { exitCode: k6Code, sendMs, drainedMs },
    webhooks: {
      deliveries,
      status5xx,
      ackMs: { p50: q(ackMs, 0.5), p95: q(ackMs, 0.95), p99: q(ackMs, 0.99), max: q(ackMs, 1) },
    },
    heads: { pushed: ackAt.size, outcome },
    checkLatencyMs: {
      analysed,
      p50: q(latencies, 0.5),
      p95: q(latencies, 0.95),
      p99: q(latencies, 0.99),
      max: q(latencies, 1),
      targetP95: 90_000,
    },
    queue: { peakWaiting, peakActive },
    rss,
    throughput: {
      analysesPerMin: analysed / (drainedMs / 60_000),
      meanServerMsPerAnalysis: Math.round(meanServerMs),
      perSlotPerMin: 60_000 / Math.max(1, meanServerMs),
    },
    sizing: {
      peakChecksPerSec: Number(peakPerSec.toFixed(2)),
      slotsAtTwiceHeadroom: slots,
      note: 'slots = peak rate × 2 × mean analysis time on this synthetic repository; scale by the real repos’ analysis time (B6: trpc, SCIP on)',
    },
  };
  const json = join(outDir, `${summary.date}.json`);
  writeFileSync(json, `${JSON.stringify(summary, null, 2)}\n`);
  const s = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
  const pass = (ok: boolean) => (ok ? 'met' : '**not met**');
  writeFileSync(
    join(outDir, `${summary.date}.md`),
    [
      `# B9 webhook load run (${summary.date})`,
      '',
      'Generated by `pnpm --filter @ahal/worker load`. The real API and workers, Postgres 16, Redis 7 and git, with a fake GitHub REST API; k6 (`evaluation/load/webhooks.js`) sends signed `pull_request.synchronize` deliveries.',
      '',
      `**Limits.** One host (${summary.host.cpus} CPUs, ${summary.host.memGiB} GiB) runs everything: k6, the API, ${CONCURRENCY} worker slots, Postgres and Redis. The repository is synthetic (${MODULES * FILES_PER_MODULE} TypeScript files, ${MAIN_COMMITS} commits) and SCIP is ${SCIP ? 'on' : 'off'}; a real repository usually costs more per analysis, and GitHub's own latency is not included. These figures show the pipeline's own capacity and queueing under bursts; staging confirms them on real repositories.`,
      '',
      '## Load',
      '',
      `- ${PRS} open PRs, base rate ${BASE_PER_MIN}/min (20,000 a day ≈ 14/min), two bursts at ${BURST_FACTOR}× (${BASE_PER_MIN * BURST_FACTOR}/min), phases of ${values.phase}.`,
      `- 10 % of pushes are superseded at once by another push to the same PR; 5 % of deliveries are sent twice with the same delivery ID.`,
      `- ${deliveries} deliveries, ${ackAt.size} distinct heads; outcomes: ${Object.entries(outcome)
        .map(([k, v]) => `${k} ${v}`)
        .join(
          ', ',
        )} (replaced_while_queued: a newer push to the PR removed the waiting job, FR-02).`,
      '',
      '## Results',
      '',
      '| Measure | Result | Target | |',
      '| --- | ---: | ---: | --- |',
      `| Webhook → check completed, p50 | ${s(summary.checkLatencyMs.p50)} | | |`,
      `| Webhook → check completed, p95 | ${s(summary.checkLatencyMs.p95)} | ≤ 90 s (NFR-01) | ${pass(summary.checkLatencyMs.p95 <= 90_000)} |`,
      `| Webhook → check completed, p99 / max | ${s(summary.checkLatencyMs.p99)} / ${s(summary.checkLatencyMs.max)} | | |`,
      `| Failed analyses (not in the latency figures) | ${outcome.failed ?? 0} | 0 | ${pass((outcome.failed ?? 0) === 0)} |`,
      `| Webhook ACK p95 | ${summary.webhooks.ackMs.p95.toFixed(0)} ms | ≤ 1 s (inferred) | ${pass(summary.webhooks.ackMs.p95 <= 1_000)} |`,
      `| Webhook 5xx | ${status5xx} | 0 | ${pass(status5xx === 0)} |`,
      `| analyze-pr queue peak (waiting / active) | ${peakWaiting} / ${peakActive} | | |`,
      `| Process RSS start / peak / end (API + workers) | ${rss.startMiB} / ${rss.peakMiB} / ${rss.endMiB} MiB | no steady growth | |`,
      `| Analyses per minute (whole run) | ${summary.throughput.analysesPerMin.toFixed(1)} | | |`,
      `| Mean analysis time (server) | ${summary.throughput.meanServerMsPerAnalysis} ms | | |`,
      '',
      '## Sizing',
      '',
      `20,000 checks a day with bursts at ${BURST_FACTOR}× the mean rate is a peak of ${summary.sizing.peakChecksPerSec} checks/s. With 2× headroom and this run's mean analysis time, that needs ${slots} concurrent worker slot(s). Real repositories cost more per analysis (see the B6 run on trpc/trpc with SCIP), so staging sizes from the same formula with measured analysis times: slots = peak rate × 2 × mean analysis seconds.`,
      '',
    ].join('\n'),
  );
  log(
    `check p50 ${s(summary.checkLatencyMs.p50)} · p95 ${s(summary.checkLatencyMs.p95)} · ack p95 ${summary.webhooks.ackMs.p95.toFixed(0)} ms → ${json}`,
  );
} finally {
  await h.close();
  rmSync(root, { recursive: true, force: true });
}
