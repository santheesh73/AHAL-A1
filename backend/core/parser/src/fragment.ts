// GraphFragment (ADR 0011): the symbols and edges a set of files contributes to the code graph.
//
//   nodes   functions · methods · classes · exported values/types ('export') · routes · React components ·
//           jobs · one 'file' node per file (module-level code, whole-module imports)
//   edges   call (calls, `new`, interface/base-class dispatch) · render (JSX) · import · route (route → handler)
//
// EXTERNAL references (npm packages, Node, DOM, TS lib) produce no edge. UNRESOLVED references produce an edge
// with `dst = null` and a reason: they stay visible in counts and in the report, and traversal never follows
// them. Nothing is guessed. Pure and deterministic: equal inputs give equal, sorted output.
import type { UnresolvedReason } from '@ahal/contracts';
import {
  normalizeSnapshot,
  type GraphEdge,
  type GraphEdgeKind,
  type GraphSymbol,
  type SymbolKind,
} from '@ahal/core-graph';

import {
  classifyFile,
  classifySyntactic,
  resolveImport,
  resolveTypeName,
  type ClassifyContext,
  type ClassifiedSite,
} from './classify.js';
import type { ModuleResolver, WorkspacePackage } from './modules.js';
import type { TsParser } from './runtime.js';
import type { ScipLookup } from './scip.js';
import { extractSites, spanContains } from './sites.js';
import type {
  CallSite,
  Declaration,
  FileSites,
  RouteHandlerRef,
  RouteRegistration,
  Span,
} from './sites.js';
import { fileSymbolId } from './symbol-id.js';
import { isTestPath } from './test-path.js';

export interface ParseConfig {
  /** Regular expression sources matched against the file path: exported functions/classes there are jobs. */
  jobPathPatterns: readonly string[];
  /** Regular expression sources matched against the symbol name of exported functions/classes. */
  jobNamePatterns: readonly string[];
  /** Extra test-file path patterns, on top of `*.test.*`, `*.spec.*` and `__tests__/`. */
  testPathPatterns: readonly string[];
}

export const DEFAULT_PARSE_CONFIG: ParseConfig = {
  jobPathPatterns: ['(^|/)(jobs?|workers?|cron|queues?)/'],
  jobNamePatterns: ['(Job|Worker|Processor)$'],
  testPathPatterns: [],
};

export interface GraphFragment {
  /** Sorted by id, unique. */
  symbols: GraphSymbol[];
  /** Sorted, unique. */
  edges: GraphEdge[];
}

/** A file after tree-sitter extraction. */
export interface ParsedFile {
  sites: FileSites;
  /** Number of lines in the file (the `file` node spans all of them). */
  lineCount: number;
}

export interface FragmentOptions {
  modules: ModuleResolver;
  scip?: ScipLookup | null;
  workspacePackages?: readonly WorkspacePackage[];
  semanticSkipped?: ReadonlySet<string>;
  config?: Partial<ParseConfig>;
  /** Files whose symbols and edges are emitted. Default: every file. All files still serve as resolution context. */
  emit?: ReadonlySet<string>;
}

export interface SourceFile {
  path: string;
  text: string;
}

interface CompiledConfig {
  jobPath: RegExp[];
  jobName: RegExp[];
  testPath: RegExp[];
}

const compile = (sources: readonly string[], what: string): RegExp[] =>
  sources.map((source) => {
    try {
      return new RegExp(source);
    } catch {
      throw new Error(`invalid ${what} pattern: ${source}`);
    }
  });

const compileConfig = (config: Partial<ParseConfig> | undefined): CompiledConfig => ({
  jobPath: compile(config?.jobPathPatterns ?? DEFAULT_PARSE_CONFIG.jobPathPatterns, 'job path'),
  jobName: compile(config?.jobNamePatterns ?? DEFAULT_PARSE_CONFIG.jobNamePatterns, 'job name'),
  testPath: compile(config?.testPathPatterns ?? DEFAULT_PARSE_CONFIG.testPathPatterns, 'test path'),
});

const COMPONENT_WRAPPERS = new Set(['memo', 'forwardRef', 'observer', 'lazy']);
const COMPONENT_BASES = new Set(['Component', 'PureComponent', 'React']);
const ASSET_SPECIFIER = /\.(css|scss|sass|less|svg|png|jpe?g|gif|webp|ico|md|mdx|html|txt)$/;
const CALLABLE = new Set(['function', 'method', 'class']);
const MAX_HERITAGE_DEPTH = 6;

const lineOf = (line: number) => line + 1;

/** 1-based inclusive line range of a span (an end at column 0 belongs to the previous line). */
function lines(span: Span): [number, number] {
  const start = lineOf(span.start.line);
  const endLine =
    span.end.col === 0 && span.end.line > span.start.line ? span.end.line - 1 : span.end.line;
  return [start, Math.max(start, lineOf(endLine))];
}

const basename = (path: string) => path.slice(path.lastIndexOf('/') + 1);

// --- node classification plug-ins ------------------------------------------------------------------------

interface KindContext {
  file: FileSites;
  config: CompiledConfig;
}

/** A plug-in refines the kind of a declaration; the first plug-in that answers wins. Pure. */
type KindPlugin = (decl: Declaration, ctx: KindContext) => SymbolKind | null;

const isTopLevel = (d: Declaration) => !d.qualifiedName.includes('.');

/** React components: capitalised top-level functions in JSX files, memo/forwardRef/observer wrappers, class components. */
const componentPlugin: KindPlugin = (d, { file }) => {
  if (!isTopLevel(d) || !/^[A-Z]/.test(d.name)) return null;
  if (d.kind === 'class')
    return d.heritage !== null && COMPONENT_BASES.has(d.heritage) ? 'component' : null;
  if (!/\.[jt]sx$/.test(file.path)) return null;
  if (d.kind === 'function') return 'component';
  if (d.kind === 'variable')
    return file.callSites.some(
      (s) => s.enclosing === d.id && s.name !== null && COMPONENT_WRAPPERS.has(s.name),
    )
      ? 'component'
      : null;
  return null;
};

/** Background jobs: exported top-level functions/classes in a job path or with a job-like name (configurable). */
const jobPlugin: KindPlugin = (d, { file, config }) => {
  if (!d.exported || !isTopLevel(d) || (d.kind !== 'function' && d.kind !== 'class')) return null;
  return config.jobPath.some((r) => r.test(file.path)) || config.jobName.some((r) => r.test(d.name))
    ? 'job'
    : null;
};

const KIND_PLUGINS: readonly KindPlugin[] = [componentPlugin, jobPlugin];

function baseKind(d: Declaration): SymbolKind | null {
  switch (d.kind) {
    case 'function':
      return 'function';
    case 'method':
      return 'method';
    case 'class':
      return 'class';
    case 'interface':
    case 'type':
    case 'enum':
    case 'namespace':
    case 'variable':
      return d.exported ? 'export' : null;
    case 'property':
      return null;
    default: {
      const never: never = d.kind;
      throw new Error(`unknown declaration kind ${String(never)}`);
    }
  }
}

// --- symbols ------------------------------------------------------------------------------------------------

function exportedRoots(file: FileSites): Set<string> {
  const out = new Set<string>();
  for (const e of file.exports) if (e.source === null && e.local !== null) out.add(e.local);
  for (const d of file.declarations) if (d.exported && isTopLevel(d)) out.add(d.name);
  return out;
}

interface FileSymbols {
  symbols: GraphSymbol[];
  /** Declaration ID → the symbol that stands for it (itself, its nearest emitted ancestor, or the file). */
  anchor: Map<string, string>;
}

function symbolsOf(parsed: ParsedFile, config: CompiledConfig): FileSymbols {
  const file = parsed.sites;
  const test = isTestPath(file.path) || config.testPath.some((r) => r.test(file.path));
  const roots = exportedRoots(file);
  const symbols: GraphSymbol[] = [
    {
      id: fileSymbolId(file.path),
      name: basename(file.path),
      kind: 'file',
      file: file.path,
      lineStart: 1,
      lineEnd: Math.max(1, parsed.lineCount),
      isExported: false,
      isTest: test,
    },
  ];
  const emitted = new Set<string>();
  const kindCtx: KindContext = { file, config };
  for (const d of file.declarations) {
    let kind = baseKind(d);
    if (kind === null) continue;
    for (const plugin of KIND_PLUGINS) {
      const refined = plugin(d, kindCtx);
      if (refined) {
        kind = refined;
        break;
      }
    }
    const [lineStart, lineEnd] = lines(d.span);
    emitted.add(d.qualifiedName);
    symbols.push({
      id: d.id,
      name: d.qualifiedName,
      kind,
      file: file.path,
      lineStart,
      lineEnd,
      isExported: d.exported || roots.has(d.qualifiedName.split('.')[0]!),
      isTest: test,
    });
  }
  // Declarations that do not become nodes (private fields, local types, …) anchor to their nearest ancestor.
  const idByName = new Map<string, string>();
  for (const d of file.declarations)
    if (emitted.has(d.qualifiedName)) idByName.set(d.qualifiedName, d.id);
  const anchor = new Map<string, string>();
  for (const d of file.declarations) {
    const segments = d.qualifiedName.split('.');
    let target = fileSymbolId(file.path);
    for (let n = segments.length; n > 0; n--) {
      const hit = idByName.get(segments.slice(0, n).join('.'));
      if (hit) {
        target = hit;
        break;
      }
    }
    anchor.set(d.id, target);
  }
  return { symbols, anchor };
}

// --- routes -------------------------------------------------------------------------------------------------

const safeRoutePath = (path: string) =>
  path.replace(/:([A-Za-z0-9_]+)/g, '{$1}').replace(/[#:~]/g, '_');

interface RouteNode {
  symbol: GraphSymbol;
  route: RouteRegistration;
}

function routeNodes(file: FileSites, test: boolean): RouteNode[] {
  const seen = new Map<string, number>();
  return file.routes.map((route) => {
    const base = `${file.path}#route(${route.method} ${safeRoutePath(route.path)})`;
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    const isConvention = route.framework === 'next-app' || route.framework === 'next-pages';
    // File-convention routes live in their handler: reuse the handler declaration's lines.
    let span: Span = route.span;
    if (isConvention) {
      const handler = route.handlers[0];
      const decl = handler ? declarationFor(file, handler) : null;
      span = decl?.span ?? { start: { line: 0, col: 0 }, end: { line: 0, col: 1 } };
    }
    const [lineStart, lineEnd] = lines(span);
    return {
      route,
      symbol: {
        id: n > 1 ? `${base}~${n}` : base,
        name: `${route.method} ${route.path}`,
        kind: 'route',
        file: file.path,
        lineStart,
        lineEnd,
        isExported: false,
        isTest: test,
      },
    };
  });
}

/** Declaration a file-convention handler name refers to (`default` → the default export). */
function declarationFor(file: FileSites, handler: RouteHandlerRef): Declaration | null {
  if (handler.name === 'default')
    return file.declarations.find((d) => d.isDefault) ?? defaultViaLocal(file);
  return file.declarations.find((d) => d.qualifiedName === handler.name) ?? null;
}

function defaultViaLocal(file: FileSites): Declaration | null {
  const local = file.exports.find((e) => e.exported === 'default')?.local;
  return local ? (file.declarations.find((d) => d.qualifiedName === local) ?? null) : null;
}

// --- edges --------------------------------------------------------------------------------------------------

type EdgeDraft = Omit<GraphEdge, 'reason'> & { reason?: UnresolvedReason | null };

const unresolvedEdge = (
  src: string,
  kind: GraphEdgeKind,
  reason: UnresolvedReason,
  line: number,
): EdgeDraft => ({ src, dst: null, kind, resolution: 'UNRESOLVED', reason, line });

const resolvedEdge = (
  src: string,
  dst: string,
  kind: GraphEdgeKind,
  resolution: 'SEMANTIC' | 'SYNTACTIC',
  line: number,
): EdgeDraft => ({ src, dst, kind, resolution, reason: null, line });

/** Finds `member` on a class/interface, following `implements`/`extends` up to a bounded depth. */
function findMember(
  ctx: ClassifyContext,
  file: FileSites,
  type: Declaration,
  member: string,
  depth = 0,
  seen = new Set<string>(),
): Declaration | null {
  if (depth > MAX_HERITAGE_DEPTH || seen.has(type.id)) return null;
  seen.add(type.id);
  const direct = file.declarations.find(
    (d) => d.kind === 'method' && d.qualifiedName === `${type.qualifiedName}.${member}`,
  );
  if (direct) return direct;
  const parents = [...(type.heritage ? [type.heritage] : []), ...type.implements];
  for (const parentName of parents) {
    const parent = resolveTypeName(ctx, file, parentName);
    if (parent?.kind !== 'decl') continue;
    const parentFile = ctx.files.get(parent.path) as FileSites | undefined;
    if (!parentFile) continue;
    const hit = findMember(ctx, parentFile, parent.decl, member, depth + 1, seen);
    if (hit) return hit;
  }
  return null;
}

class EdgeBuilder {
  readonly edges: EdgeDraft[] = [];

  constructor(
    private readonly known: ReadonlySet<string>,
    private readonly files: ReadonlySet<string>,
  ) {}

  /** Maps a resolver target to an existing symbol: itself, its nearest known ancestor, or its file. */
  private anchorOf(target: string): string | null {
    if (this.known.has(target)) return target;
    const hash = target.indexOf('#');
    if (hash === -1) return this.files.has(target) ? target : null;
    const path = target.slice(0, hash);
    const segments = target
      .slice(hash + 1)
      .replace(/[:~].*$/, '')
      .split('.');
    for (let n = segments.length - 1; n > 0; n--) {
      const candidate = `${path}#${segments.slice(0, n).join('.')}`;
      if (this.known.has(candidate)) return candidate;
    }
    return this.files.has(path) ? path : null;
  }

  site(src: string, classified: ClassifiedSite): void {
    const kind: GraphEdgeKind = classified.site.kind === 'jsx' ? 'render' : 'call';
    const line = lineOf(classified.site.span.start.line);
    switch (classified.resolution) {
      case 'EXTERNAL':
        return;
      case 'UNRESOLVED':
        this.edges.push(unresolvedEdge(src, kind, classified.reason ?? 'unsupported_syntax', line));
        return;
      case 'SEMANTIC':
      case 'SYNTACTIC': {
        const dst = classified.target ? this.anchorOf(classified.target) : null;
        if (dst === null) this.edges.push(unresolvedEdge(src, kind, 'unsupported_syntax', line));
        else if (dst !== src)
          this.edges.push(resolvedEdge(src, dst, kind, classified.resolution, line));
        return;
      }
      default: {
        const never: never = classified.resolution;
        throw new Error(`unknown resolution ${String(never)}`);
      }
    }
  }

  target(
    src: string,
    target: string,
    kind: GraphEdgeKind,
    resolution: 'SEMANTIC' | 'SYNTACTIC',
    line: number,
  ): void {
    const dst = this.anchorOf(target);
    if (dst === null) this.edges.push(unresolvedEdge(src, kind, 'unsupported_syntax', line));
    else if (dst !== src) this.edges.push(resolvedEdge(src, dst, kind, resolution, line));
  }
}

function handlerSite(file: FileSites, route: RouteRegistration, h: RouteHandlerRef): CallSite {
  const plain = h.root === h.name;
  return {
    kind: 'call',
    shape: plain ? 'identifier' : 'member',
    callee: '',
    nameAt: h.at,
    name: h.name,
    rootKind: 'identifier',
    rootName: h.root,
    rootAt: h.at,
    throughCall: false,
    chain: [],
    thisContext: 'none',
    importSpecifier: null,
    span: route.span,
    enclosing: fileSymbolId(file.path),
    inError: false,
  };
}

/** Edges of one file. `known` / `files` describe every symbol and file of the snapshot. */
function edgesOf(
  ctx: ClassifyContext,
  parsed: ParsedFile,
  symbols: FileSymbols,
  routes: readonly RouteNode[],
  known: ReadonlySet<string>,
  allFiles: ReadonlySet<string>,
): EdgeDraft[] {
  const file = parsed.sites;
  const builder = new EdgeBuilder(known, allFiles);
  const fileId = fileSymbolId(file.path);
  const declById = new Map(file.declarations.map((d) => [d.id, d]));

  // Calls, `new`, JSX. Sites inside an inline route handler belong to the route.
  const inlineRoutes = routes.filter(
    (r) => r.route.framework === 'express-like' || r.route.framework === 'fastify-route',
  );
  const sameSpan = (a: Span, b: Span) =>
    a.start.line === b.start.line &&
    a.start.col === b.start.col &&
    a.end.line === b.end.line &&
    a.end.col === b.end.col;
  for (const classified of classifyFile(ctx, file)) {
    // The registration call itself (`app.get(...)`) is the route node, not a dependency of its container.
    if (inlineRoutes.some((r) => sameSpan(r.route.span, classified.site.span))) continue;
    const enclosing = declById.get(classified.site.enclosing);
    let src = symbols.anchor.get(classified.site.enclosing) ?? fileId;
    const owner = inlineRoutes
      .filter((r) => spanContains(r.route.span, classified.site.span.start))
      .filter((r) => !enclosing || !spanWithin(enclosing.span, r.route.span))
      .sort((a, b) => spanSize(a.route.span) - spanSize(b.route.span))[0];
    if (owner) src = owner.symbol.id;
    builder.site(src, classified);
  }

  // Imports (whole-file dependencies): the importing file → the imported declaration, barrels followed.
  for (const imp of file.imports) {
    if (ASSET_SPECIFIER.test(imp.specifier)) continue;
    const line = lineOf(imp.at.line);
    const res = ctx.modules.resolve(imp.specifier, file.path);
    if (res.kind === 'external') continue;
    if (res.path === null) {
      builder.edges.push(unresolvedEdge(fileId, 'import', 'unsupported_syntax', line));
      continue;
    }
    if (imp.imported === '*') {
      builder.target(fileId, fileSymbolId(res.path), 'import', 'SYNTACTIC', line);
      continue;
    }
    const owner = resolveImport(ctx, file.path, imp);
    if (owner?.kind === 'external') continue;
    if (!owner) builder.edges.push(unresolvedEdge(fileId, 'import', 'unsupported_syntax', line));
    else builder.target(fileId, owner.decl.id, 'import', 'SYNTACTIC', line);
  }
  for (const dyn of file.dynamicImports) {
    const line = lineOf(dyn.at.line);
    const src = symbols.anchor.get(dyn.enclosing) ?? fileId;
    if (dyn.literal === null) {
      builder.edges.push(unresolvedEdge(src, 'import', 'dynamic_import', line));
      continue;
    }
    const res = ctx.modules.resolve(dyn.literal, file.path);
    if (res.kind === 'external' || ASSET_SPECIFIER.test(dyn.literal)) continue;
    if (res.path === null)
      builder.edges.push(unresolvedEdge(src, 'import', 'dynamic_import', line));
    else builder.target(src, fileSymbolId(res.path), 'import', 'SYNTACTIC', line);
  }

  // Routes → handlers.
  for (const { route, symbol } of routes) {
    const line = Math.max(1, symbol.lineStart);
    for (const handler of route.handlers) {
      if (route.framework === 'next-app' || route.framework === 'next-pages') {
        const decl = declarationFor(file, handler);
        if (decl) builder.target(symbol.id, decl.id, 'route', 'SYNTACTIC', line);
        continue;
      }
      const classified = classifySyntactic(ctx, file, handlerSite(file, route, handler));
      if (classified.resolution === 'EXTERNAL') continue;
      if (classified.resolution === 'UNRESOLVED') {
        // A handler that is plainly not a function (a constant, an option object) is not a dependency worth a
        // dangling edge; only calls we failed to follow are reported.
        if (classified.reason === 'computed_call') continue;
        builder.edges.push(
          unresolvedEdge(symbol.id, 'route', classified.reason ?? 'unsupported_syntax', line),
        );
      } else if (classified.target)
        builder.target(symbol.id, classified.target, 'route', classified.resolution, line);
    }
  }

  // Inheritance and interface dispatch.
  for (const decl of file.declarations) {
    if (decl.kind !== 'class' && decl.kind !== 'interface') continue;
    const srcId = symbols.anchor.get(decl.id) ?? fileId;
    const line = lineOf(decl.span.start.line);
    const parents = [...(decl.heritage ? [decl.heritage] : []), ...decl.implements];
    for (const parentName of parents) {
      const parent = resolveTypeName(ctx, file, parentName);
      if (parent?.kind === 'external') continue;
      if (!parent) {
        // A type with no local declaration and no import is ambient (lib / global): nothing to depend on.
        if (file.imports.some((i) => i.local === parentName))
          builder.edges.push(unresolvedEdge(srcId, 'call', 'unsupported_syntax', line));
        continue;
      }
      builder.target(srcId, parent.decl.id, 'call', 'SYNTACTIC', line);
      const parentFile = ctx.files.get(parent.path) as FileSites | undefined;
      if (!parentFile) continue;
      for (const member of file.declarations) {
        if (member.kind !== 'method') continue;
        const prefix = `${decl.qualifiedName}.`;
        if (!member.qualifiedName.startsWith(prefix)) continue;
        const name = member.qualifiedName.slice(prefix.length);
        if (name.includes('.')) continue;
        const base = findMember(ctx, parentFile, parent.decl, name);
        if (!base || !CALLABLE.has(base.kind)) continue;
        const memberLine = lineOf(member.span.start.line);
        const memberId = symbols.anchor.get(member.id) ?? srcId;
        // Dispatch: callers of the base member reach the override. Deliberately one-way — an edge back from the
        // override to the base member would make every sibling implementer "affected" by a change to one of them.
        builder.target(base.id, memberId, 'call', 'SYNTACTIC', memberLine);
      }
    }
  }
  return builder.edges;
}

const spanWithin = (inner: Span, outer: Span) =>
  spanContains(outer, inner.start) &&
  (spanContains(outer, inner.end) ||
    (inner.end.line === outer.end.line && inner.end.col === outer.end.col));

const spanSize = (s: Span) => (s.end.line - s.start.line) * 10_000 + (s.end.col - s.start.col);

// --- public API ---------------------------------------------------------------------------------------------

/**
 * Builds the fragment of already-extracted files. Every file is resolution context; only `options.emit` files
 * (default: all) contribute symbols and edges.
 */
export function buildFragment(
  parsedFiles: readonly ParsedFile[],
  options: FragmentOptions,
): GraphFragment {
  const config = compileConfig(options.config);
  const files = new Map<string, FileSites>(parsedFiles.map((p) => [p.sites.path, p.sites]));
  const ctx: ClassifyContext = {
    scip: options.scip ?? null,
    modules: options.modules,
    files,
    ...(options.workspacePackages ? { workspacePackages: options.workspacePackages } : {}),
    ...(options.semanticSkipped ? { semanticSkipped: options.semanticSkipped } : {}),
  };
  const ordered = [...parsedFiles].sort((a, b) => (a.sites.path < b.sites.path ? -1 : 1));
  const perFile = new Map<string, FileSymbols>();
  const routesByFile = new Map<string, RouteNode[]>();
  const known = new Set<string>();
  for (const p of ordered) {
    const fs = symbolsOf(p, config);
    const test = fs.symbols[0]!.isTest;
    const routes = routeNodes(p.sites, test);
    perFile.set(p.sites.path, fs);
    routesByFile.set(p.sites.path, routes);
    for (const s of fs.symbols) known.add(s.id);
    for (const r of routes) known.add(r.symbol.id);
  }
  const allFiles = new Set(files.keys());

  const symbols: GraphSymbol[] = [];
  const edges: GraphEdge[] = [];
  for (const p of ordered) {
    if (options.emit && !options.emit.has(p.sites.path)) continue;
    const fs = perFile.get(p.sites.path)!;
    const routes = routesByFile.get(p.sites.path)!;
    symbols.push(...fs.symbols, ...routes.map((r) => r.symbol));
    for (const e of edgesOf(ctx, p, fs, routes, known, allFiles))
      edges.push({ ...e, reason: e.reason ?? null });
  }
  const normalized = normalizeSnapshot('', symbols, edges);
  return { symbols: [...normalized.symbols], edges: [...normalized.edges] };
}

/**
 * Parses `files` with tree-sitter and builds their fragment. Files over the parser's size budget keep only their
 * `file` node (their call sites are not seen — the semantic indexer's skip list marks them `parse_timeout`).
 */
export function parseFiles(
  files: readonly SourceFile[],
  parser: TsParser,
  options: FragmentOptions,
): GraphFragment {
  const parsed: ParsedFile[] = [];
  for (const f of files) {
    const tree = parser.parse(f.path, f.text);
    const lineCount = f.text === '' ? 1 : f.text.split('\n').length;
    if (!tree) {
      parsed.push({
        sites: {
          path: f.path,
          declarations: [],
          imports: [],
          exports: [],
          callSites: [],
          dynamicImports: [],
          routes: [],
          bindings: [],
          errorNodes: 0,
        },
        lineCount,
      });
      continue;
    }
    parsed.push({ sites: extractSites(f.path, tree), lineCount });
    tree.delete();
  }
  return buildFragment(parsed, options);
}
