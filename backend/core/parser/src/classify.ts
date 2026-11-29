// Classifies every call site (ADR 0002):
//   SEMANTIC   — SCIP gives a definition inside the repo (or a local binding);
//   SYNTACTIC  — no SCIP answer, but an import or name binding identifies an in-repo target;
//   EXTERNAL   — the target lives outside the repo (npm package, Node/DOM/TS lib); excluded from the
//                UNRESOLVED rate because impact traversal never needs it;
//   UNRESOLVED — none of the above, with a reason. Nothing is guessed.
import type { UnresolvedReason } from '@ahal/contracts';

import type { ModuleResolver } from './modules.js';
import { isLocalSymbol, scipDescriptorName, type ScipLookup } from './scip.js';
import type { CallSite, Declaration, FileSites, ImportBinding } from './sites.js';

export type SiteResolution = 'SEMANTIC' | 'SYNTACTIC' | 'EXTERNAL' | 'UNRESOLVED';

export type ResolvedVia =
  'scip' | 'scip-local' | 'import' | 'local' | 'this' | 'global' | 'carry' | null;

export interface ClassifiedSite {
  site: CallSite;
  resolution: SiteResolution;
  reason: UnresolvedReason | null;
  /** Symbol ID of the in-repo target when known (SEMANTIC / SYNTACTIC). */
  target: string | null;
  via: ResolvedVia;
}

/** Globals that are never in the repo (ECMAScript, Node, DOM, test runners). */
export const KNOWN_GLOBALS = new Set([
  'Array',
  'ArrayBuffer',
  'BigInt',
  'Boolean',
  'DataView',
  'Date',
  'Error',
  'EvalError',
  'Intl',
  'JSON',
  'Map',
  'Math',
  'Number',
  'Object',
  'Promise',
  'Proxy',
  'RangeError',
  'Reflect',
  'RegExp',
  'Set',
  'String',
  'Symbol',
  'SyntaxError',
  'TypeError',
  'URIError',
  'WeakMap',
  'WeakRef',
  'WeakSet',
  'Uint8Array',
  'Int32Array',
  'Float64Array',
  'AbortController',
  'AbortSignal',
  'Blob',
  'Buffer',
  'console',
  'crypto',
  'decodeURIComponent',
  'encodeURIComponent',
  'fetch',
  'FormData',
  'globalThis',
  'Headers',
  'isNaN',
  'isFinite',
  'parseFloat',
  'parseInt',
  'process',
  'queueMicrotask',
  'Request',
  'require',
  'Response',
  'setImmediate',
  'setInterval',
  'setTimeout',
  'clearInterval',
  'clearTimeout',
  'structuredClone',
  'TextDecoder',
  'TextEncoder',
  'URL',
  'URLSearchParams',
  'atob',
  'btoa',
  'window',
  'document',
  'navigator',
  'localStorage',
  'sessionStorage',
  'location',
  'history',
  'alert',
  'confirm',
  'requestAnimationFrame',
  'cancelAnimationFrame',
  'Event',
  'CustomEvent',
  'EventTarget',
  'MutationObserver',
  'ResizeObserver',
  'IntersectionObserver',
  'Worker',
  'WebSocket',
  'XMLHttpRequest',
  'Image',
  'performance',
  'module',
  'exports',
  'describe',
  'it',
  'test',
  'expect',
  'beforeAll',
  'beforeEach',
  'afterAll',
  'afterEach',
  'vi',
  'jest',
  'suite',
  'expectTypeOf',
  'assertType',
]);

export interface ClassifyContext {
  scip: ScipLookup | null;
  modules: ModuleResolver;
  /** Declarations of every file in the snapshot, by path (targets for SCIP definitions and imports). */
  declarations: ReadonlyMap<string, readonly Declaration[]>;
  /** Files the semantic indexer skipped (size/time budget): their failures are `parse_timeout`. */
  semanticSkipped?: ReadonlySet<string>;
}

const samePos = (a: { line: number; col: number }, b: { line: number; col: number }) =>
  a.line === b.line && a.col === b.col;

function declarationAt(
  ctx: ClassifyContext,
  path: string,
  at: { line: number; col: number },
): Declaration | null {
  return ctx.declarations.get(path)?.find((d) => samePos(d.nameAt, at)) ?? null;
}

function exportedTarget(ctx: ClassifyContext, path: string | null, name: string): string | null {
  if (!path) return null;
  const decls = ctx.declarations.get(path);
  if (!decls) return null;
  const hit =
    name === 'default'
      ? decls.find((d) => d.isDefault)
      : decls.find((d) => d.qualifiedName === name);
  return hit?.id ?? null;
}

function memberTarget(
  ctx: ClassifyContext,
  path: string | null,
  owner: string,
  member: string,
): string | null {
  if (!path) return null;
  return (
    ctx.declarations.get(path)?.find((d) => d.qualifiedName === `${owner}.${member}`)?.id ?? null
  );
}

const enclosingClass = (file: FileSites, site: CallSite): string | null => {
  const enclosing = file.declarations.find((d) => d.id === site.enclosing);
  if (!enclosing) return null;
  const segments = enclosing.qualifiedName.split('.');
  for (let i = segments.length; i > 0; i--) {
    const qn = segments.slice(0, i).join('.');
    if (file.declarations.some((d) => d.qualifiedName === qn && d.kind === 'class')) return qn;
  }
  return null;
};

function viaScip(ctx: ClassifyContext, file: FileSites, site: CallSite): ClassifiedSite | null {
  if (!ctx.scip) return null;
  const symbol = ctx.scip.symbolAt(file.path, site.nameAt);
  if (!symbol) return null;
  const def = ctx.scip.definitionOf(symbol, file.path);
  if (isLocalSymbol(symbol)) {
    const target = def ? (declarationAt(ctx, file.path, def.at)?.id ?? null) : null;
    return { site, resolution: 'SEMANTIC', reason: null, target, via: 'scip-local' };
  }
  if (!def) return { site, resolution: 'EXTERNAL', reason: null, target: null, via: 'scip' };
  const decl = declarationAt(ctx, def.path, def.at);
  return {
    site,
    resolution: 'SEMANTIC',
    reason: null,
    target: decl?.id ?? `${def.path}#${scipDescriptorName(symbol)}`,
    via: 'scip',
  };
}

function viaImport(
  ctx: ClassifyContext,
  file: FileSites,
  site: CallSite,
  binding: ImportBinding,
): ClassifiedSite {
  const res = ctx.modules.resolve(binding.specifier, file.path);
  if (res.kind === 'external')
    return { site, resolution: 'EXTERNAL', reason: null, target: null, via: 'import' };
  let target: string | null;
  if (site.shape === 'identifier') {
    target = binding.imported === '*' ? null : exportedTarget(ctx, res.path, binding.imported);
  } else if (site.throughCall) {
    target = null; // receiver is a return value: its type is unknown without the semantic tier
  } else if (binding.imported === '*') {
    target = exportedTarget(ctx, res.path, site.name ?? '');
  } else {
    target = memberTarget(
      ctx,
      res.path,
      binding.imported === 'default'
        ? (ctx.declarations.get(res.path ?? '')?.find((d) => d.isDefault)?.qualifiedName ?? '')
        : binding.imported,
      site.name ?? '',
    );
  }
  if (target) return { site, resolution: 'SYNTACTIC', reason: null, target, via: 'import' };
  // Identifier calls of an imported internal function are still a resolved binding even if the export is a
  // re-export we cannot follow syntactically; member calls on imported values need types.
  if (site.shape === 'identifier')
    return {
      site,
      resolution: 'SYNTACTIC',
      reason: null,
      target: res.path ? `${res.path}#${binding.imported}` : null,
      via: 'import',
    };
  return { site, resolution: 'UNRESOLVED', reason: 'untyped_any', target: null, via: null };
}

const unresolved = (site: CallSite, reason: UnresolvedReason): ClassifiedSite => ({
  site,
  resolution: 'UNRESOLVED',
  reason,
  target: null,
  via: null,
});

/** Syntactic tier only (no SCIP): also used for changed files at PR time (hybrid strategy). */
export function classifySyntactic(
  ctx: ClassifyContext,
  file: FileSites,
  site: CallSite,
  imports: ReadonlyMap<string, ImportBinding>,
): ClassifiedSite {
  if (site.shape === 'eval') return unresolved(site, 'eval');
  if (site.shape === 'computed') return unresolved(site, 'computed_call');
  if (
    site.rootKind === 'dynamic_import' ||
    (site.rootName !== null && file.dynamicImportBindings.has(site.rootName))
  )
    return unresolved(site, 'dynamic_import');
  if (site.shape === 'iife')
    return { site, resolution: 'SYNTACTIC', reason: null, target: null, via: 'local' };

  if (site.shape === 'super') {
    const cls = enclosingClass(file, site);
    return cls
      ? { site, resolution: 'SYNTACTIC', reason: null, target: null, via: 'this' }
      : unresolved(site, 'unsupported_syntax');
  }

  if (site.rootKind === 'this' && site.shape === 'member' && !site.throughCall) {
    const cls = enclosingClass(file, site);
    const target = cls ? memberTarget(ctx, file.path, cls, site.name ?? '') : null;
    return target
      ? { site, resolution: 'SYNTACTIC', reason: null, target, via: 'this' }
      : unresolved(site, 'untyped_any');
  }

  if (site.rootKind === 'identifier' && site.rootName !== null) {
    const binding = imports.get(site.rootName);
    if (binding) return viaImport(ctx, file, site, binding);
    const local = file.functionLike.get(site.rootName);
    if (local) {
      if (site.shape === 'identifier')
        return { site, resolution: 'SYNTACTIC', reason: null, target: local, via: 'local' };
      const target = site.throughCall
        ? null
        : memberTarget(ctx, file.path, site.rootName, site.name ?? '');
      return target
        ? { site, resolution: 'SYNTACTIC', reason: null, target, via: 'local' }
        : unresolved(site, 'untyped_any');
    }
    const declared = file.declarations.find(
      (d) => d.name === site.rootName && d.kind !== 'property',
    );
    if (declared) {
      const target =
        site.shape === 'member' && !site.throughCall
          ? memberTarget(ctx, file.path, declared.qualifiedName, site.name ?? '')
          : null;
      return target
        ? { site, resolution: 'SYNTACTIC', reason: null, target, via: 'local' }
        : unresolved(site, 'untyped_any');
    }
    if (file.valueBindings.has(site.rootName)) return unresolved(site, 'untyped_any');
    if (KNOWN_GLOBALS.has(site.rootName))
      return { site, resolution: 'EXTERNAL', reason: null, target: null, via: 'global' };
    return unresolved(site, 'untyped_any');
  }
  return unresolved(site, 'unsupported_syntax');
}

export function importMap(file: FileSites): Map<string, ImportBinding> {
  const map = new Map<string, ImportBinding>();
  for (const b of file.imports) if (!map.has(b.local)) map.set(b.local, b);
  return map;
}

/** Classifies one site with both tiers: SCIP first, then syntax; `parse_timeout` when the semantic indexer skipped the file. */
export function classifySite(
  ctx: ClassifyContext,
  file: FileSites,
  site: CallSite,
  imports: ReadonlyMap<string, ImportBinding>,
): ClassifiedSite {
  if (site.shape === 'eval') return unresolved(site, 'eval');
  const semantic = viaScip(ctx, file, site);
  if (semantic) return semantic;
  const syntactic = classifySyntactic(ctx, file, site, imports);
  if (
    syntactic.resolution === 'UNRESOLVED' &&
    ctx.semanticSkipped?.has(file.path) &&
    syntactic.reason !== 'eval' &&
    syntactic.reason !== 'computed_call' &&
    syntactic.reason !== 'dynamic_import'
  ) {
    return { ...syntactic, reason: 'parse_timeout' };
  }
  if (syntactic.resolution === 'UNRESOLVED' && site.inError)
    return { ...syntactic, reason: 'unsupported_syntax' };
  return syntactic;
}

/** Classifies every call site in a file, in source order. */
export function classifyFile(ctx: ClassifyContext, file: FileSites): ClassifiedSite[] {
  const imports = importMap(file);
  return file.callSites.map((site) => classifySite(ctx, file, site, imports));
}
