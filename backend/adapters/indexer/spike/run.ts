// B1 resolver spike runner (I/O side). Pure measurement logic lives in @ahal/core-parser/spike.
//
//   pnpm --filter @ahal/indexer spike --repo trpc --mode no-deps [--prs 20] [--accuracy 5] [--cache <dir>]
//   pnpm --filter @ahal/indexer spike --report      # re-render report.md from the JSON results
//
// For each benchmark repo (evaluation/repos.yaml):
//   1. take the 20 most recent squash-merged PRs before the pinned commit that change at least one source file;
//   2. build the full two-tier snapshot at the parent of the oldest one (the base);
//   3. replay each PR with the hybrid strategy against that base and time every stage;
//   4. for a few PRs, build a full snapshot at the PR head and compare the hybrid against it.
// Modes: `no-deps` runs no repository code at all; `with-deps` installs dependencies first (no lifecycle
// scripts, but the repo's package manager and its plugins do run — see ADR 0002-resolver).
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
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
  type FileSites,
  type FileSummary,
  type PathAlias,
  type TsParser,
  type WorkspacePackage,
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
  unresolvedByArea,
  touchedSurvival,
  verdictFor,
  type AccuracySample,
  type Agreement,
  type IndexRun,
  type PrSample,
  type RepoSpikeResult,
  type SpikeMode,
  type UnresolvedExample,
} from '@ahal/core-parser/spike';

import {
  addWorktree,
  changedPaths,
  checkout,
  cloneBlobless,
  countCommits,
  detectPackageManager,
  diffU0,
  discoverPathAliases,
  discoverTsProjects,
  discoverCustomConditions,
  discoverWorkspacePackages,
  firstParentLog,
  git,
  installDependencies,
  isSourcePath,
  listFiles,
  loadGrammarBytes,
  packageManagerEnv,
  prefetchBlobs,
  prNumberFromSubject,
  readSourceFiles,
  removeWorktree,
  runScipTypescript,
  showFile,
} from '../src/index.js';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const OUT_DIR = join(REPO_ROOT, 'evaluation/reports/b1-resolver');
const SCIP_MAX_FILE_BYTES = 1_000_000;

const ReposFile = z.object({
  repos: z.array(
    z.object({
      name: z.string().regex(/^[a-z0-9-]+$/),
      url: z.url(),
      commit: z.string().regex(/^[0-9a-f]{40}$/),
      reason: z.string(),
    }),
  ),
});

const log = (msg: string) => process.stderr.write(`[b1] ${msg}\n`);
const now = () => performance.now();
const runnerRssMb = () => Math.round(process.resourceUsage().maxRSS / 1024);
const byString = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

async function selectPrs(dir: string, pinned: string, count: number) {
  const history = await firstParentLog(dir, pinned, 5000);
  const picked: { number: number; sha: string; parent: string }[] = [];
  for (const c of history) {
    if (picked.length >= count) break;
    const number = prNumberFromSubject(c.subject);
    if (number === null || c.parents.length !== 1) continue;
    if (!(await changedPaths(dir, c.parents[0]!, c.sha)).some(isSourcePath)) continue;
    picked.push({ number, sha: c.sha, parent: c.parents[0]! });
  }
  return picked;
}

interface Layout {
  all: string[];
  workspacePackages: WorkspacePackage[];
  aliases: PathAlias[];
}

interface Snapshot {
  files: FileSites[];
  classified: Map<string, ClassifiedSite[]>;
  ctx: ClassifyContext;
  tooLarge: string[];
  parseMs: number;
  classifyMs: number;
  bytes: number;
  scipDocuments: number;
  scipCovered: number;
}

async function readLayout(dir: string, commit: string): Promise<Layout> {
  const all = await listFiles(dir, commit);
  const customConditions = await discoverCustomConditions(dir, all);
  const [workspacePackages, aliases] = await Promise.all([
    discoverWorkspacePackages(dir, all, customConditions),
    discoverPathAliases(dir, all),
  ]);
  return { all, workspacePackages, aliases };
}

const resolverFor = (layout: Layout, extraFiles: Iterable<string> = []) =>
  createModuleResolver({
    files: [...layout.all, ...extraFiles],
    workspacePackages: layout.workspacePackages,
    aliases: layout.aliases,
  });

async function buildSnapshot(
  dir: string,
  layout: Layout,
  parser: TsParser,
  scipBytes: Uint8Array | null,
): Promise<Snapshot> {
  const read = await readSourceFiles(dir, layout.all.filter(isSourcePath));
  let t = now();
  const files: FileSites[] = [];
  const tooLarge = [...read.tooLarge];
  const semanticSkipped = new Set<string>();
  for (const f of read.files) {
    const tree = parser.parse(f.path, f.text);
    if (!tree) {
      tooLarge.push(f.path);
      continue;
    }
    files.push(extractSites(f.path, tree));
    tree.delete();
    if (Buffer.byteLength(f.text) > SCIP_MAX_FILE_BYTES) semanticSkipped.add(f.path);
  }
  const parseMs = now() - t;
  const scip = scipBytes ? decodeScipIndex(scipBytes) : null;
  const ctx: ClassifyContext = {
    scip,
    modules: resolverFor(layout),
    files: new Map(files.map((f) => [f.path, f])),
    workspacePackages: layout.workspacePackages,
    semanticSkipped,
  };
  t = now();
  const classified = new Map(files.map((f) => [f.path, classifyFile(ctx, f)]));
  const classifyMs = now() - t;
  return {
    files,
    classified,
    ctx,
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
    .sort(([a], [b]) => byString(a, b))
    .flatMap(([path, rows]) =>
      rows
        .filter((r) => r.resolution === 'UNRESOLVED')
        .map((r) => ({
          path,
          line: r.site.span.start.line,
          shape: r.site.shape,
          name: r.site.name,
          reason: r.reason ?? 'unknown',
        })),
    );
  if (all.length <= n) return all;
  const step = all.length / n;
  return Array.from({ length: n }, (_, i) => all[Math.floor(i * step)]!);
}

async function parseVersion(
  dir: string,
  commit: string,
  path: string,
  parser: TsParser,
): Promise<FileSites | undefined> {
  const text = await showFile(dir, commit, path);
  const tree = text === null ? null : parser.parse(path, text);
  if (!tree) return undefined;
  const sites = extractSites(path, tree);
  tree.delete();
  return sites;
}

async function run(
  name: string,
  mode: SpikeMode,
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

  await checkout(dir, base, { keepNodeModules: mode === 'with-deps' });
  const layout = await readLayout(dir, base);
  const pm = await detectPackageManager(dir, layout.all);
  let install: IndexRun['install'] = null;
  if (mode === 'with-deps') {
    log(
      `${name}: installing dependencies with ${pm} (no lifecycle scripts; runs the repo's package manager)`,
    );
    install = await installDependencies(dir, pm, {
      env: await packageManagerEnv(dir, join(cache, `${name}-bin`)),
    });
    log(
      `${name}: install ${install.ok ? 'ok' : 'FAILED'} in ${Math.round(install.durationMs / 1000)} s`,
    );
  }

  const projects = discoverTsProjects(layout.all);
  const indexPath = join(cache, `${name}-${mode}.scip`);
  log(`${name}: scip-typescript over ${projects.length} projects`);
  const snapshotStart = now();
  const scipRun = await runScipTypescript({
    cwd: dir,
    output: indexPath,
    projects,
    maxOldSpaceMb: 10_240,
    timeoutMs: 90 * 60_000,
  });
  log(
    `${name}: index ${scipRun.ok ? 'ok' : 'FAILED'} in ${Math.round(scipRun.durationMs / 1000)} s, peak ${scipRun.peakRssMb} MB, ${scipRun.indexBytes} bytes`,
  );
  // A failed or timed-out run leaves a partial index: never use it.
  const scipBytes = scipRun.ok ? new Uint8Array(await readFile(indexPath)) : null;

  const parser = await createParser(await loadGrammarBytes());
  const snap = await buildSnapshot(dir, layout, parser, scipBytes);
  const metrics = summarize(snap.files, [...snap.classified.values()].flat(), snap.tooLarge.length);
  let t = now();
  const baseSnapshot = buildBaseSnapshot(snap.files, snap.classified);
  const buildMs = now() - t;
  const snapshotTotalMs = now() - snapshotStart;
  const runnerPeakRssMb = runnerRssMb();
  log(
    `${name}: ${metrics.callSites} call sites, UNRESOLVED ${(metrics.unresolvedRate * 100).toFixed(1)}%; snapshot ${Math.round(snapshotTotalMs / 1000)} s`,
  );

  const prSamples: PrSample[] = [];
  const hybridByPr = new Map<number, Map<string, ClassifiedSite[]>>();
  for (const pr of prs) {
    const touched = (await changedPaths(dir, pr.parent, pr.sha)).filter(isSourcePath);
    await prefetchBlobs(dir, pr.sha, touched); // untimed: a blobless clone fetches blobs over the network
    await prefetchBlobs(dir, pr.parent, touched);

    t = now();
    const t0 = t;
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
    const files = new Map<string, FileSummary>(snap.ctx.files);
    for (const [p, f] of headSites) files.set(p, f);
    const ctx: ClassifyContext = {
      scip: null,
      modules: resolverFor(layout, headSites.keys()),
      files,
      workspacePackages: layout.workspacePackages,
    };
    const hybrid = new Map(
      [...headSites].map(([p, f]) => [p, hybridClassifyFile(baseSnapshot, ctx, f)] as const),
    );
    const t3 = now();

    // Old line ranges come from the parent version (in production: the stored base snapshot) — untimed.
    const before = new Map<string, FileSites>();
    for (const d of diff.filter((x) => x.status !== 'added' && isSourcePath(x.oldPath ?? x.path))) {
      const old = await parseVersion(dir, pr.parent, d.oldPath ?? d.path, parser);
      if (old) before.set(d.oldPath ?? d.path, old);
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
    const t5 = now();
    const reached = reverseBfs(baseSnapshot.reverse, changed, 6);
    const t6 = now();

    const rows = [...hybrid.values()].flat();
    const survival = { before: 0, survived: 0 };
    const touchedSurv = { before: 0, survived: 0 };
    const lineSurvival = { before: 0, survived: 0 };
    for (const d of diff.filter((x) => x.status === 'modified' || x.status === 'renamed')) {
      const b = before.get(d.oldPath ?? d.path);
      const a = headSites.get(d.path);
      if (!b || !a) continue;
      const pairs = [
        [
          survival,
          idSurvival(
            b.declarations.map((x) => x.id),
            a.declarations.map((x) => x.id),
          ),
        ],
        [touchedSurv, touchedSurvival(d, b, a)],
        [lineSurvival, idSurvival(lineIds(b), lineIds(a))],
      ] as const;
      for (const [acc, s] of pairs) {
        acc.before += s.before;
        acc.survived += s.survived;
      }
    }
    hybridByPr.set(pr.number, hybrid);
    const tm = {
      readMs: t1 - t0,
      parseMs: t2 - t1,
      resolveMs: t3 - t2,
      changedSymbolsMs: t5 - t4,
      traverseMs: t6 - t5,
    };
    prSamples.push({
      number: pr.number,
      sha: pr.sha,
      parent: pr.parent,
      stalenessCommits: await countCommits(dir, `${base}..${pr.parent}`),
      changedFiles: diff.length,
      changedSourceFiles: changedSources.length,
      linesChanged: linesChanged(diff),
      timings: {
        readMs: Math.round(tm.readMs),
        parseMs: Math.round(tm.parseMs),
        resolveMs: Math.round(tm.resolveMs),
        changedSymbolsMs: Math.round(tm.changedSymbolsMs),
        traverseMs: Math.round(tm.traverseMs),
        totalMs: Math.round(
          tm.readMs + tm.parseMs + tm.resolveMs + tm.changedSymbolsMs + tm.traverseMs,
        ),
      },
      sites: rows.length,
      carried: rows.filter((r) => r.via === 'carry').length,
      resolvedFresh: rows.filter(
        (r) => r.via !== 'carry' && (r.resolution === 'SYNTACTIC' || r.resolution === 'SEMANTIC'),
      ).length,
      external: rows.filter((r) => r.resolution === 'EXTERNAL').length,
      unresolved: rows.filter((r) => r.resolution === 'UNRESOLVED').length,
      changedSymbols: changed.length,
      reached: reached.filter((x) => x.depth > 0).length,
      maxDepthReached: reached.reduce((m, x) => Math.max(m, x.depth), 0),
      idSurvival: survival,
      touchedIdSurvival: touchedSurv,
      lineIdSurvival: lineSurvival,
    });
  }
  log(`${name}: replayed ${prSamples.length} PRs`);

  const accuracy: AccuracySample[] = [];
  if (mode === 'no-deps' && accuracyCount > 0) {
    const step = Math.max(1, Math.floor(prs.length / accuracyCount));
    for (const pr of prs.filter((_, i) => i % step === 0).slice(0, accuracyCount)) {
      const wt = join(cache, `${name}-wt-${pr.number}`);
      await rm(wt, { recursive: true, force: true });
      await addWorktree(dir, wt, pr.sha);
      try {
        const headLayout = await readLayout(dir, pr.sha);
        const out = join(cache, `${name}-head-${pr.number}.scip`);
        const headRun = await runScipTypescript({
          cwd: wt,
          output: out,
          projects: discoverTsProjects(headLayout.all),
          maxOldSpaceMb: 10_240,
          timeoutMs: 90 * 60_000,
        });
        if (!headRun.ok) {
          log(`${name}: head index for #${pr.number} failed; skipped`);
          continue;
        }
        // Reference: the full two-tier pipeline on the head commit (fresh SCIP index, all files re-parsed).
        const truth = await buildSnapshot(
          wt,
          headLayout,
          parser,
          new Uint8Array(await readFile(out)),
        );
        const hybrid = hybridByPr.get(pr.number) ?? new Map<string, ClassifiedSite[]>();
        const agg: Agreement = {
          sites: 0,
          truthResolved: 0,
          sameTarget: 0,
          sameResolution: 0,
          missed: 0,
          freshSites: 0,
          freshTruthResolved: 0,
          freshSameTarget: 0,
        };
        for (const [path, rows] of hybrid) {
          const a = compareToTruth(rows, truth.classified.get(path) ?? []);
          for (const k of Object.keys(agg) as (keyof Agreement)[]) agg[k] += a[k];
        }
        accuracy.push({ pr: pr.number, headIndexMs: Math.round(headRun.durationMs), ...agg });
        log(
          `${name}: accuracy #${pr.number}: ${agg.sameTarget}/${agg.truthResolved} same target (fresh ${agg.freshSameTarget}/${agg.freshTruthResolved})`,
        );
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
      projects: projects.length,
      install: install && { ...install, durationMs: Math.round(install.durationMs) },
      note: scipRun.ok ? null : scipRun.timedOut ? 'timed out' : `exit ${scipRun.exitCode}`,
    },
    parse: { durationMs: Math.round(snap.parseMs), files: snap.files.length, bytes: snap.bytes },
    scipCoverage: { files: snap.files.length, covered: snap.scipCovered },
    classifyMs: Math.round(snap.classifyMs),
    snapshotTotalMs: Math.round(snapshotTotalMs),
    runnerPeakRssMb,
    metrics,
    baseGraph: {
      nodesWithCallers: baseSnapshot.reverse.size,
      edges: baseSnapshot.edges,
      buildMs: Math.round(buildMs),
    },
    examples: sampleExamples(snap.classified, 12),
    topUnresolvedRoots: topUnresolvedRoots([...snap.classified.values()].flat(), 15),
    unresolvedAreas: unresolvedByArea([...snap.classified.values()].flat(), 12),
    prs: prSamples,
    accuracy,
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
  results.sort((a, b) => byString(order(a), order(b)));
  const pooled = (mode: SpikeMode, scope: 'all' | 'source' = 'all') =>
    `${(pooledUnresolvedRate(results, mode, scope) * 100).toFixed(1)}%`;
  const md = [
    '# B1 resolver spike — measurements',
    '',
    'Generated by `pnpm --filter @ahal/indexer spike --report` from the JSON files in this folder. Method and',
    'decision: [ADR 0002-resolver](../../../docs/adr/0002-resolver.md). Rates count only call sites whose target',
    'should be in the repo (SEMANTIC + SYNTACTIC + UNRESOLVED); EXTERNAL calls (npm packages, Node/DOM/TS lib)',
    'are reported separately. No source text is stored: call sites appear as path:line, shape and identifier name.',
    '',
    '## Summary',
    '',
    renderSummaryTable(results),
    '',
    `Pooled UNRESOLVED rate (each repo once): **${pooled('no-deps')}** without dependencies, **${pooled('with-deps')}** with dependencies installed. Product code only (test files excluded): ${pooled('no-deps', 'source')} / ${pooled('with-deps', 'source')}.`,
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
    accuracy: { type: 'string', default: '5' },
    cache: { type: 'string', default: process.env.AHAL_SPIKE_CACHE },
    report: { type: 'boolean', default: false },
  },
});

if (values.repo) {
  const mode = z.enum(['no-deps', 'with-deps']).parse(values.mode);
  // No shared, predictable default: an explicit cache dir, or a fresh private temp dir (no reuse).
  const cache = values.cache ?? (await mkdtemp(join(tmpdir(), 'ahal-b1-')));
  await mkdir(cache, { recursive: true });
  await run(values.repo, mode, Number(values.prs), Number(values.accuracy), cache);
}
if (values.report || values.repo) await renderReport();
