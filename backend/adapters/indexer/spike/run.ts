// B1 resolver spike runner (I/O side). Pure measurement logic lives in @ahal/core-parser/spike.
//
//   pnpm --filter @ahal/indexer spike --repo trpc --mode no-deps [--prs 20] [--accuracy 3]
//   pnpm --filter @ahal/indexer spike --report      # re-render report.md from the JSON results
//
// For each benchmark repo (evaluation/repos.yaml):
//   1. pick the 20 most recent squash-merged PRs before the pinned commit that touch 1–50 files incl. source;
//   2. build the full two-tier snapshot at the parent of the oldest one (the base);
//   3. replay each PR with the hybrid strategy against that base and time every stage;
//   4. for a few PRs, build a full index at the PR head and compare (accuracy of the hybrid).
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { parse as parseYaml } from 'yaml';
import { z } from 'zod';

import {
  classifyFile,
  createModuleResolver,
  createParser,
  decodeScipIndex,
  extractSites,
  type ClassifiedSite,
  type ClassifyContext,
  type Declaration,
  type FileSites,
  type TsParser,
} from '@ahal/core-parser';
import {
  buildBaseSnapshot,
  changedSymbols,
  compareToTruth,
  hybridClassifyFile,
  idSurvival,
  lineIds,
  linesChanged,
  parseDiffHunks,
  pooledUnresolvedRate,
  renderRepoSection,
  renderSummaryTable,
  reverseBfs,
  summarize,
  topUnresolvedRoots,
  verdictFor,
  type AccuracySample,
  type IndexRun,
  type PrSample,
  type RepoSpikeResult,
  type UnresolvedExample,
} from '@ahal/core-parser/spike';

import {
  addWorktree,
  checkout,
  cloneBlobless,
  countCommits,
  detectPackageManager,
  diffU0,
  discoverPathAliases,
  discoverWorkspacePackages,
  firstParentLog,
  git,
  installDependencies,
  isSourcePath,
  listFiles,
  loadGrammarBytes,
  packageManagerEnv,
  prNumberFromSubject,
  readSourceFiles,
  removeWorktree,
  runScipTypescript,
  showFile,
  type WorkspaceMode,
} from '../src/index.js';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const OUT_DIR = join(REPO_ROOT, 'evaluation/reports/b1-resolver');

const ReposFile = z.object({
  repos: z.array(
    z.object({
      name: z.string(),
      url: z.url(),
      commit: z.string().regex(/^[0-9a-f]{40}$/),
      reason: z.string(),
    }),
  ),
});

const log = (msg: string) => process.stderr.write(`[b1] ${msg}\n`);
const now = () => performance.now();

async function selectPrs(dir: string, pinned: string, count: number) {
  const history = await firstParentLog(dir, pinned, 3000);
  const picked: { number: number; sha: string; parent: string }[] = [];
  for (const c of history) {
    if (picked.length >= count) break;
    const number = prNumberFromSubject(c.subject);
    if (number === null || c.parents.length !== 1) continue;
    const names = (await git(dir, ['diff', '--name-only', c.parents[0]!, c.sha]))
      .split('\n')
      .filter(Boolean);
    if (names.length === 0 || names.length > 50 || !names.some(isSourcePath)) continue;
    picked.push({ number, sha: c.sha, parent: c.parents[0]! });
  }
  return picked;
}

interface Snapshot {
  files: FileSites[];
  byPath: Map<string, FileSites>;
  classified: Map<string, ClassifiedSite[]>;
  ctx: ClassifyContext;
  layout: {
    workspacePackages: Awaited<ReturnType<typeof discoverWorkspacePackages>>;
    aliases: Awaited<ReturnType<typeof discoverPathAliases>>;
  };
  tooLarge: string[];
  parseMs: number;
  classifyMs: number;
  bytes: number;
  scipDocuments: number;
  scipCovered: number;
}

async function buildSnapshot(
  dir: string,
  commit: string,
  parser: TsParser,
  scipBytes: Uint8Array | null,
): Promise<Snapshot> {
  const all = await listFiles(dir, commit);
  const sources = all.filter(isSourcePath);
  const [workspacePackages, aliases] = await Promise.all([
    discoverWorkspacePackages(dir, all),
    discoverPathAliases(dir, all),
  ]);
  const read = await readSourceFiles(dir, sources);
  let t = now();
  const files: FileSites[] = [];
  const tooLarge = [...read.skipped];
  for (const f of read.files) {
    const tree = parser.parse(f.path, f.text);
    if (!tree) {
      tooLarge.push(f.path);
      continue;
    }
    files.push(extractSites(f.path, tree));
    tree.delete();
  }
  const parseMs = now() - t;
  const scip = scipBytes ? decodeScipIndex(scipBytes) : null;
  const ctx: ClassifyContext = {
    scip,
    modules: createModuleResolver({ files: all, workspacePackages, aliases }),
    declarations: new Map(files.map((f) => [f.path, f.declarations])),
    semanticSkipped: new Set(tooLarge),
  };
  t = now();
  const classified = new Map(files.map((f) => [f.path, classifyFile(ctx, f)]));
  const classifyMs = now() - t;
  return {
    files,
    byPath: new Map(files.map((f) => [f.path, f])),
    classified,
    ctx,
    layout: { workspacePackages, aliases },
    tooLarge,
    parseMs,
    classifyMs,
    bytes: read.bytes,
    scipDocuments: scip?.documentCount ?? 0,
    scipCovered: scip ? files.filter((f) => scip.hasDocument(f.path)).length : 0,
  };
}

function sampleExamples(classified: Map<string, ClassifiedSite[]>, n: number): UnresolvedExample[] {
  const all = [...classified.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .flatMap(([path, rows]) =>
      rows
        .filter((r) => r.resolution === 'UNRESOLVED')
        .map((r) => ({
          path,
          line: r.site.span.start.line,
          callee: r.site.callee,
          reason: r.reason ?? 'unknown',
        })),
    );
  if (all.length <= n) return all;
  const step = all.length / n;
  return Array.from({ length: n }, (_, i) => all[Math.floor(i * step)]!);
}

async function run(
  name: string,
  mode: 'no-deps' | 'with-deps',
  prCount: number,
  accuracyCount: number,
  cache: string,
) {
  const repos = ReposFile.parse(
    parseYaml(await readFile(join(REPO_ROOT, 'evaluation/repos.yaml'), 'utf8')),
  );
  const repo = repos.repos.find((r) => r.name === name);
  if (!repo)
    throw new Error(`unknown repo ${name}; known: ${repos.repos.map((r) => r.name).join(', ')}`);
  await mkdir(cache, { recursive: true });
  const dir = join(cache, name);
  try {
    await git(dir, ['rev-parse', '--git-dir']);
  } catch {
    log(`cloning ${repo.url}`);
    await cloneBlobless(repo.url, dir);
  }
  try {
    await git(dir, ['cat-file', '-e', `${repo.commit}^{commit}`]);
  } catch {
    await git(dir, ['fetch', '--quiet', '--filter=blob:none', 'origin', repo.commit]);
  }

  const prs = await selectPrs(dir, repo.commit, prCount);
  if (prs.length === 0) throw new Error('no eligible PRs');
  const base = prs[prs.length - 1]!.parent;
  log(
    `${name}: ${prs.length} PRs (#${prs[prs.length - 1]!.number}…#${prs[0]!.number}); base ${base.slice(0, 12)}`,
  );

  await checkout(dir, base);
  if (mode === 'no-deps') await git(dir, ['clean', '-fdxq']);
  const allFiles = await listFiles(dir, base);
  const pm = await detectPackageManager(dir, allFiles);
  const pmEnv = await packageManagerEnv(dir, join(cache, `${name}-bin`));
  let install: IndexRun['install'] = null;
  if (mode === 'with-deps') {
    log(`${name}: installing dependencies with ${pm} (no lifecycle scripts)`);
    install = await installDependencies(dir, pm, { env: pmEnv });
    log(
      `${name}: install ${install.ok ? 'ok' : 'FAILED'} in ${Math.round(install.durationMs / 1000)} s`,
    );
  }

  const workspaces: WorkspaceMode = pm === 'pnpm' ? 'pnpm' : pm === 'yarn' ? 'yarn' : 'none';
  const indexPath = join(cache, `${name}-${mode}.scip`);
  log(`${name}: scip-typescript (${workspaces} workspaces)`);
  const scipRun = await runScipTypescript({
    cwd: dir,
    output: indexPath,
    workspaces,
    maxOldSpaceMb: 10_240,
    timeoutMs: 90 * 60_000,
    env: pmEnv,
  });
  log(
    `${name}: index ${scipRun.ok ? 'ok' : 'FAILED'} in ${Math.round(scipRun.durationMs / 1000)} s, peak ${scipRun.peakRssMb} MB, ${scipRun.indexBytes} bytes`,
  );
  const scipBytes = scipRun.indexBytes > 0 ? new Uint8Array(await readFile(indexPath)) : null;

  const parser = await createParser(await loadGrammarBytes());
  const snap = await buildSnapshot(dir, base, parser, scipBytes);
  const metrics = summarize(snap.files, [...snap.classified.values()].flat(), snap.tooLarge.length);
  log(
    `${name}: ${metrics.callSites} call sites, UNRESOLVED ${(metrics.unresolvedRate * 100).toFixed(1)}%`,
  );

  const t = now();
  const baseSnapshot = buildBaseSnapshot(snap.files, snap.classified);
  const buildMs = now() - t;

  const prSamples: PrSample[] = [];
  const hybridByPr = new Map<number, Map<string, ClassifiedSite[]>>();
  for (const pr of prs) {
    const t0 = now();
    const diff = parseDiffHunks(await diffU0(dir, pr.parent, pr.sha));
    const changedSources = diff.filter((d) => d.status !== 'deleted' && isSourcePath(d.path));
    const heads: { path: string; text: string }[] = [];
    for (const d of changedSources) {
      const text = await showFile(dir, pr.sha, d.path);
      if (text !== null) heads.push({ path: d.path, text });
    }
    const t1 = now();
    const headSites = new Map<string, FileSites>();
    for (const h of heads) {
      const tree = parser.parse(h.path, h.text);
      if (!tree) continue;
      headSites.set(h.path, extractSites(h.path, tree));
      tree.delete();
    }
    const t2 = now();
    const declarations = new Map<string, readonly Declaration[]>(snap.ctx.declarations);
    for (const [p, f] of headSites) declarations.set(p, f.declarations);
    const ctx: ClassifyContext = {
      scip: null,
      modules: createModuleResolver({ files: [...allFiles, ...headSites.keys()], ...snap.layout }),
      declarations,
    };
    const hybrid = new Map(
      [...headSites].map(([p, f]) => [p, hybridClassifyFile(baseSnapshot, ctx, f)] as const),
    );
    const t3 = now();

    // Parent versions give exact old line ranges; in production they are the stored base snapshot (untimed here).
    const before = new Map<string, FileSites>();
    for (const d of diff.filter((x) => x.status !== 'added' && isSourcePath(x.oldPath ?? x.path))) {
      const text = await showFile(dir, pr.parent, d.oldPath ?? d.path);
      const tree = text === null ? null : parser.parse(d.oldPath ?? d.path, text);
      if (tree) {
        before.set(d.oldPath ?? d.path, extractSites(d.oldPath ?? d.path, tree));
        tree.delete();
      }
    }
    const t4 = now();
    const changed = [
      ...new Set(
        diff
          .filter((d) => isSourcePath(d.path) || isSourcePath(d.oldPath ?? ''))
          .flatMap((d) =>
            changedSymbols(d, before.get(d.oldPath ?? d.path), headSites.get(d.path)),
          ),
      ),
    ].sort();
    const reached = reverseBfs(baseSnapshot.reverse, changed, 6);
    const traverseMs = now() - t4;

    const rows = [...hybrid.values()].flat();
    const survival = { before: 0, survived: 0 };
    const lineSurvival = { before: 0, survived: 0 };
    for (const d of diff.filter((x) => x.status === 'modified' || x.status === 'renamed')) {
      const b = before.get(d.oldPath ?? d.path);
      const a = headSites.get(d.path);
      if (!b || !a) continue;
      const s = idSurvival(
        b.declarations.map((x) => x.id.replace(`${b.path}#`, '#')),
        a.declarations.map((x) => x.id.replace(`${a.path}#`, '#')),
      );
      const l = idSurvival(
        lineIds(b).map((x) => x.slice(b.path.length)),
        lineIds(a).map((x) => x.slice(a.path.length)),
      );
      survival.before += s.before;
      survival.survived += s.survived;
      lineSurvival.before += l.before;
      lineSurvival.survived += l.survived;
    }
    hybridByPr.set(pr.number, hybrid);
    const readMs = t1 - t0;
    const parseMs = t2 - t1;
    const resolveMs = t3 - t2;
    prSamples.push({
      number: pr.number,
      sha: pr.sha,
      parent: pr.parent,
      stalenessCommits: await countCommits(dir, `${base}..${pr.parent}`),
      changedFiles: diff.length,
      changedSourceFiles: changedSources.length,
      linesChanged: linesChanged(diff),
      timings: {
        readMs,
        parseMs,
        resolveMs,
        traverseMs,
        totalMs: readMs + parseMs + resolveMs + traverseMs,
      },
      sites: rows.length,
      carried: rows.filter((r) => r.via === 'carry').length,
      resolvedSyntactic: rows.filter(
        (r) => r.via !== 'carry' && (r.resolution === 'SYNTACTIC' || r.resolution === 'SEMANTIC'),
      ).length,
      external: rows.filter((r) => r.resolution === 'EXTERNAL').length,
      unresolved: rows.filter((r) => r.resolution === 'UNRESOLVED').length,
      changedSymbols: changed.length,
      reached: reached.length - reached.filter((x) => x.depth === 0).length,
      maxDepthReached: reached.reduce((m, x) => Math.max(m, x.depth), 0),
      idSurvival: survival,
      lineIdSurvival: lineSurvival,
    });
    log(
      `${name}: PR #${pr.number} ${Math.round(readMs + parseMs + resolveMs + traverseMs)} ms, ${rows.length} sites, ${changed.length} changed → ${reached.length} reached`,
    );
  }

  const accuracy: AccuracySample[] = [];
  if (mode === 'no-deps' && accuracyCount > 0) {
    const step = Math.max(1, Math.floor(prs.length / accuracyCount));
    for (const pr of prs.filter((_, i) => i % step === 0).slice(0, accuracyCount)) {
      const wt = join(cache, `${name}-wt-${pr.number}`);
      await rm(wt, { recursive: true, force: true });
      await addWorktree(dir, wt, pr.sha);
      try {
        const out = join(cache, `${name}-head-${pr.number}.scip`);
        const headRun = await runScipTypescript({
          cwd: wt,
          output: out,
          workspaces,
          maxOldSpaceMb: 10_240,
          timeoutMs: 90 * 60_000,
          env: await packageManagerEnv(wt, join(cache, `${name}-bin-wt`)),
        });
        if (!headRun.ok) {
          log(`${name}: head index for #${pr.number} failed`);
          continue;
        }
        const headScip = decodeScipIndex(new Uint8Array(await readFile(out)));
        const hybrid = hybridByPr.get(pr.number) ?? new Map<string, ClassifiedSite[]>();
        const headFiles = await listFiles(dir, pr.sha);
        const read = await readSourceFiles(wt, [...hybrid.keys()]);
        const sites = read.files.flatMap((f) => {
          const tree = parser.parse(f.path, f.text);
          if (!tree) return [];
          const s = extractSites(f.path, tree);
          tree.delete();
          return [s];
        });
        const declarations = new Map<string, readonly Declaration[]>(snap.ctx.declarations);
        for (const s of sites) declarations.set(s.path, s.declarations);
        const truthCtx: ClassifyContext = {
          scip: headScip,
          modules: createModuleResolver({ files: headFiles, ...snap.layout }),
          declarations,
        };
        const agg = { sites: 0, truthResolved: 0, sameTarget: 0, sameResolution: 0, missed: 0 };
        for (const s of sites) {
          const a = compareToTruth(hybrid.get(s.path) ?? [], classifyFile(truthCtx, s));
          for (const k of Object.keys(agg) as (keyof typeof agg)[]) agg[k] += a[k];
        }
        accuracy.push({ pr: pr.number, headIndexMs: headRun.durationMs, ...agg });
        log(`${name}: accuracy #${pr.number}: ${agg.sameTarget}/${agg.truthResolved} same target`);
        await rm(out, { force: true });
      } finally {
        await removeWorktree(dir, wt).catch(() => undefined);
      }
    }
  }

  const result: RepoSpikeResult = {
    repo: name,
    url: repo.url,
    pinned: repo.commit,
    baseCommit: base,
    index: {
      mode,
      ok: scipRun.ok,
      exitCode: scipRun.exitCode,
      durationMs: Math.round(scipRun.durationMs),
      peakRssMb: scipRun.peakRssMb,
      indexBytes: scipRun.indexBytes,
      documents: snap.scipDocuments,
      install: install && { ...install, durationMs: Math.round(install.durationMs) },
      note: scipRun.ok
        ? null
        : scipRun.timedOut
          ? 'timed out'
          : scipRun.stderrTail.split('\n').filter(Boolean).slice(-2).join(' / ').slice(0, 200),
    },
    parse: { durationMs: Math.round(snap.parseMs), files: snap.files.length, bytes: snap.bytes },
    scipCoverage: { files: snap.files.length, covered: snap.scipCovered },
    classifyMs: Math.round(snap.classifyMs),
    metrics,
    baseGraph: {
      nodesWithCallers: baseSnapshot.reverse.size,
      edges: baseSnapshot.edges,
      buildMs: Math.round(buildMs),
    },
    examples: sampleExamples(snap.classified, 12),
    topUnresolvedRoots: topUnresolvedRoots([...snap.classified.values()].flat(), 15),
    prs: prSamples.map((p) => ({
      ...p,
      timings: {
        readMs: Math.round(p.timings.readMs),
        parseMs: Math.round(p.timings.parseMs),
        resolveMs: Math.round(p.timings.resolveMs),
        traverseMs: Math.round(p.timings.traverseMs),
        totalMs: Math.round(p.timings.totalMs),
      },
    })),
    accuracy: accuracy.map((a) => ({ ...a, headIndexMs: Math.round(a.headIndexMs) })),
  };
  await mkdir(OUT_DIR, { recursive: true });
  await writeFile(join(OUT_DIR, `${name}.${mode}.json`), `${JSON.stringify(result, null, 2)}\n`);
  await rm(indexPath, { force: true });
  log(`${name}: wrote ${name}.${mode}.json; verdict ${verdictFor(metrics.unresolvedRate)}`);
}

async function renderReport() {
  const names = (await readdir(OUT_DIR)).filter((f) => f.endsWith('.json')).sort();
  const results = await Promise.all(
    names.map(async (f) => JSON.parse(await readFile(join(OUT_DIR, f), 'utf8')) as RepoSpikeResult),
  );
  const order = (r: RepoSpikeResult) =>
    `${['trpc', 'tanstack-query', 'cal-com'].indexOf(r.repo)}${r.index.mode}`;
  results.sort((a, b) => order(a).localeCompare(order(b)));
  const md = [
    '# B1 resolver spike — measurements',
    '',
    'Generated by `pnpm --filter @ahal/indexer spike --report` from the JSON files in this folder. Method and',
    'decision: [ADR 0002](../../../docs/adr/0002-resolver.md). Rates count only call sites whose target should be in',
    'the repo (SEMANTIC + SYNTACTIC + UNRESOLVED); EXTERNAL calls (npm packages, Node/DOM/TS lib) are reported',
    'separately.',
    '',
    '## Summary',
    '',
    renderSummaryTable(results),
    '',
    `Pooled UNRESOLVED rate across all runs: **${(pooledUnresolvedRate(results) * 100).toFixed(1)}%**.`,
    '',
    '## Per repo',
    '',
    ...results.map(renderRepoSection),
  ].join('\n');
  await writeFile(join(OUT_DIR, 'report.md'), `${md}\n`);
  log(`wrote report.md (${results.length} runs)`);
}

const { values } = parseArgs({
  options: {
    repo: { type: 'string' },
    mode: { type: 'string', default: 'no-deps' },
    prs: { type: 'string', default: '20' },
    accuracy: { type: 'string', default: '3' },
    cache: { type: 'string', default: process.env.AHAL_SPIKE_CACHE ?? join(tmpdir(), 'ahal-b1') },
    report: { type: 'boolean', default: false },
  },
});

if (values.repo) {
  const mode = z.enum(['no-deps', 'with-deps']).parse(values.mode);
  await run(values.repo, mode, Number(values.prs), Number(values.accuracy), values.cache);
}
if (values.report || values.repo) await renderReport();
