// Classifies every call site (ADR 0002-resolver):
//   SEMANTIC   — SCIP resolves the reference to a declaration inside the repo;
//   SYNTACTIC  — no SCIP answer, but an import (followed through re-exports) or a lexical binding
//                identifies the in-repo declaration;
//   EXTERNAL   — the target lives outside the repo (npm package, Node/DOM/TS lib); excluded from the
//                UNRESOLVED rate because impact traversal never needs it;
//   UNRESOLVED — anything else, with a reason. Nothing is guessed: no target is ever invented.
//
// Reasons: dynamic_import (callee reached through `import()` with no static target) · eval (`eval`,
// `Function`) · computed_call (`obj[expr]()` or a call through a runtime value: parameter, callback,
// local variable, IIFE) · untyped_any (member call on a receiver with no static type) · parse_timeout
// (file skipped by a size budget) · unsupported_syntax (a binding or syntax we cannot follow: unresolved
// module, unfollowed re-export, in-repo symbol whose definition was not indexed, parse errors).
import type { UnresolvedReason } from '@ahal/contracts';

import type { ModuleResolver, WorkspacePackage } from './modules.js';
import {
  isLocalSymbol,
  scipDescriptorName,
  scipDescriptorPath,
  scipPackage,
  type ScipLookup,
} from './scip.js';
import { lookupBinding } from './sites.js';
import type { CallSite, Declaration, ExportBinding, FileSites, ImportBinding } from './sites.js';

export type SiteResolution = 'SEMANTIC' | 'SYNTACTIC' | 'EXTERNAL' | 'UNRESOLVED';

export type ResolvedVia =
  'scip' | 'scip-local' | 'import' | 'local' | 'this' | 'global' | 'carry' | null;

export interface ClassifiedSite {
  site: CallSite;
  resolution: SiteResolution;
  reason: UnresolvedReason | null;
  /** Symbol ID of the in-repo target (always set for SEMANTIC/SYNTACTIC). */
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

/** What classification needs to know about each file of the snapshot. `FileSites` satisfies it. */
export type FileSummary = Pick<FileSites, 'declarations' | 'exports' | 'imports'>;

export interface ClassifyContext {
  scip: ScipLookup | null;
  modules: ModuleResolver;
  /** Every parsed file of the snapshot, by path. */
  files: ReadonlyMap<string, FileSummary>;
  /** Workspace packages: a SCIP symbol from one of these is in-repo even without an indexed definition. */
  workspacePackages?: readonly WorkspacePackage[];
  /** Files the semantic indexer skipped for size: their failures are `parse_timeout`. */
  semanticSkipped?: ReadonlySet<string>;
}

const samePos = (a: { line: number; col: number }, b: { line: number; col: number }) =>
  a.line === b.line && a.col === b.col;
const CALLABLE = new Set(['function', 'method', 'class']);

const unresolved = (site: CallSite, reason: UnresolvedReason): ClassifiedSite => ({
  site,
  resolution: 'UNRESOLVED',
  reason,
  target: null,
  via: null,
});
const resolved = (
  site: CallSite,
  resolution: 'SEMANTIC' | 'SYNTACTIC',
  target: string,
  via: ResolvedVia,
): ClassifiedSite => ({ site, resolution, reason: null, target, via });
const external = (site: CallSite, via: ResolvedVia): ClassifiedSite => ({
  site,
  resolution: 'EXTERNAL',
  reason: null,
  target: null,
  via,
});

function declarationAt(
  ctx: ClassifyContext,
  path: string,
  at: { line: number; col: number },
): Declaration | null {
  return ctx.files.get(path)?.declarations.find((d) => samePos(d.nameAt, at)) ?? null;
}

export type ExportResolution =
  { kind: 'decl'; decl: Declaration; path: string } | { kind: 'external' } | null;

/**
 * Resolves `name` exported by the module at `path` to its declaration, following `export { x } from`,
 * `export * from`, `export { x }` of an import, and `export default x`. Bounded depth; returns null when the
 * chain cannot be followed (never a guessed target).
 */
export function resolveExport(
  ctx: ClassifyContext,
  path: string,
  name: string,
  depth = 0,
  seen = new Set<string>(),
): ExportResolution {
  const key = `${path}\0${name}`;
  if (depth > 8 || seen.has(key)) return null;
  seen.add(key);
  const file = ctx.files.get(path);
  if (!file) return null;
  const direct =
    name === 'default'
      ? file.declarations.find((d) => d.isDefault)
      : file.declarations.find((d) => d.qualifiedName === name);
  if (direct) return { kind: 'decl', decl: direct, path };
  const followLocal = (local: string): ExportResolution => {
    const decl = file.declarations.find((d) => d.qualifiedName === local);
    if (decl) return { kind: 'decl', decl, path };
    const imp = file.imports.find((i) => i.local === local);
    return imp ? resolveImport(ctx, path, imp, depth + 1, seen) : null;
  };
  const viaExport = (e: ExportBinding): ExportResolution => {
    if (e.source === null) return e.local ? followLocal(e.local) : null;
    const target = ctx.modules.resolve(e.source, path);
    if (target.kind === 'external') return { kind: 'external' };
    if (!target.path) return null;
    return resolveExport(
      ctx,
      target.path,
      e.local === '*' ? name : (e.local ?? name),
      depth + 1,
      seen,
    );
  };
  for (const e of file.exports) {
    if (e.exported !== name) continue;
    const r = viaExport(e);
    if (r) return r;
  }
  if (name !== 'default') {
    for (const e of file.exports) {
      if (e.exported !== '*') continue;
      const r = viaExport(e);
      if (r) return r;
    }
  }
  return null;
}

export function resolveImport(
  ctx: ClassifyContext,
  fromPath: string,
  binding: ImportBinding,
  depth = 0,
  seen = new Set<string>(),
): ExportResolution {
  const target = ctx.modules.resolve(binding.specifier, fromPath);
  if (target.kind === 'external') return { kind: 'external' };
  if (!target.path || binding.imported === '*') return null;
  return resolveExport(ctx, target.path, binding.imported, depth, seen);
}

const memberOf = (
  ctx: ClassifyContext,
  path: string,
  owner: string,
  member: string,
): Declaration | null =>
  ctx.files
    .get(path)
    ?.declarations.find((d) => d.qualifiedName === `${owner}.${member}` && CALLABLE.has(d.kind)) ??
  null;

function viaScip(ctx: ClassifyContext, file: FileSites, site: CallSite): ClassifiedSite | null {
  if (!ctx.scip) return null;
  const symbol = ctx.scip.symbolAt(file.path, site.nameAt);
  if (!symbol) return null;
  const def = ctx.scip.definitionOf(symbol, file.path);
  if (isLocalSymbol(symbol)) {
    // A local function/class declaration is a real target; a parameter, callback or variable is not.
    const decl = def ? declarationAt(ctx, file.path, def.at) : null;
    if (decl && CALLABLE.has(decl.kind)) return resolved(site, 'SEMANTIC', decl.id, 'scip-local');
    // TypeScript gives an import whose module it cannot resolve (dependencies not installed, unknown
    // alias) a local symbol. That is not a runtime value: let the syntactic tier follow the import.
    if (site.rootKind === 'identifier' && site.rootName !== null) {
      const binding = lookupBinding(file, site.rootName, site.rootAt ?? site.nameAt);
      if (binding && 'imported' in binding) return null;
    }
    return unresolved(site, 'computed_call');
  }
  if (def) {
    const decl = declarationAt(ctx, def.path, def.at);
    if (decl) return resolved(site, 'SEMANTIC', decl.id, 'scip');
    // Defined in-repo where tree-sitter has no declaration (object-literal member, overload, …): the SCIP
    // symbol itself names the definition.
    return resolved(site, 'SEMANTIC', `${def.path}#${scipDescriptorName(symbol)}`, 'scip');
  }
  // No definition in the index: external — unless the symbol belongs to one of the repo's own packages
  // (reached through node_modules type declarations, or its project was not indexed).
  const pkg = scipPackage(symbol);
  const workspace = pkg ? ctx.workspacePackages?.find((w) => w.name === pkg) : undefined;
  if (!workspace) return external(site, 'scip');
  const inPackage = scipDescriptorPath(symbol);
  const path =
    inPackage === null ? null : workspace.dir ? `${workspace.dir}/${inPackage}` : inPackage;
  const qn = scipDescriptorName(symbol);
  const decl = path
    ? ctx.files.get(path)?.declarations.find((d) => d.qualifiedName === qn)
    : undefined;
  return decl
    ? resolved(site, 'SEMANTIC', decl.id, 'scip')
    : unresolved(site, 'unsupported_syntax');
}

function enclosingClass(file: FileSites, site: CallSite): Declaration | null {
  const enclosing = file.declarations.find((d) => d.id === site.enclosing);
  if (!enclosing) return null;
  const segments = enclosing.qualifiedName.split('.');
  for (let i = segments.length; i > 0; i--) {
    const qn = segments.slice(0, i).join('.');
    const cls = file.declarations.find((d) => d.qualifiedName === qn && d.kind === 'class');
    if (cls) return cls;
  }
  return null;
}

/** Resolves a call rooted at identifier `root` (`root()` when `member` is null, else `root.member()`). */
function bindIdentifier(
  ctx: ClassifyContext,
  file: FileSites,
  site: CallSite,
  root: string,
  member: string | null,
  deep = false,
): ClassifiedSite {
  const binding = lookupBinding(file, root, site.rootAt ?? site.nameAt);
  if (binding && 'imported' in binding) {
    const res = ctx.modules.resolve(binding.specifier, file.path);
    if (res.kind === 'external') return external(site, 'import');
    if (site.throughCall) return unresolved(site, 'untyped_any');
    const owner: ExportResolution =
      binding.imported === '*'
        ? member !== null && res.path
          ? resolveExport(ctx, res.path, member)
          : null
        : resolveImport(ctx, file.path, binding);
    if (owner?.kind === 'external') return external(site, 'import');
    if (!owner) return unresolved(site, 'unsupported_syntax');
    if (deep) return unresolved(site, 'untyped_any');
    if (member === null || binding.imported === '*') {
      return CALLABLE.has(owner.decl.kind)
        ? resolved(site, 'SYNTACTIC', owner.decl.id, 'import')
        : unresolved(site, 'computed_call');
    }
    const target = memberOf(ctx, owner.path, owner.decl.qualifiedName, member);
    return target
      ? resolved(site, 'SYNTACTIC', target.id, 'import')
      : unresolved(site, 'untyped_any');
  }
  if (binding) {
    switch (binding.kind) {
      case 'dynamic_import': {
        if (binding.specifier === null) return unresolved(site, 'dynamic_import');
        const res = ctx.modules.resolve(binding.specifier, file.path);
        if (res.kind === 'external') return external(site, 'import');
        const r =
          res.path && member !== null && !site.throughCall && !deep
            ? resolveExport(ctx, res.path, member)
            : null;
        return r?.kind === 'decl' && CALLABLE.has(r.decl.kind)
          ? resolved(site, 'SYNTACTIC', r.decl.id, 'import')
          : unresolved(site, 'dynamic_import');
      }
      case 'function':
      case 'class': {
        if (site.throughCall || deep) return unresolved(site, 'untyped_any');
        if (member === null)
          return binding.declId
            ? resolved(site, 'SYNTACTIC', binding.declId, 'local')
            : unresolved(site, 'unsupported_syntax');
        const decl = file.declarations.find((d) => d.id === binding.declId);
        const target = decl ? memberOf(ctx, file.path, decl.qualifiedName, member) : null;
        return target
          ? resolved(site, 'SYNTACTIC', target.id, 'local')
          : unresolved(site, 'untyped_any');
      }
      case 'value': {
        if (member === null) return unresolved(site, 'computed_call');
        if (deep) return unresolved(site, 'untyped_any');
        // Module-level object/namespace with declared members (`const api = { list() {} }; api.list()`).
        const decl =
          binding.scope === null
            ? file.declarations.find((d) => d.qualifiedName === root)
            : undefined;
        const target =
          decl && !site.throughCall ? memberOf(ctx, file.path, decl.qualifiedName, member) : null;
        return target
          ? resolved(site, 'SYNTACTIC', target.id, 'local')
          : unresolved(site, 'untyped_any');
      }
      default: {
        const never: never = binding.kind;
        throw new Error(`unknown binding kind ${String(never)}`);
      }
    }
  }
  if (KNOWN_GLOBALS.has(root)) return external(site, 'global');
  return unresolved(site, 'untyped_any');
}

/** Declaration a type name refers to from `file`: a local class/interface, or an imported one. */
export function resolveTypeName(
  ctx: ClassifyContext,
  file: FileSites,
  typeName: string,
): ExportResolution {
  const local = file.declarations.find(
    (d) => d.qualifiedName === typeName && (d.kind === 'class' || d.kind === 'interface'),
  );
  if (local) return { kind: 'decl', decl: local, path: file.path };
  const imp = file.imports.find((i) => i.local === typeName);
  return imp ? resolveImport(ctx, file.path, imp) : null;
}

/**
 * `this.svc.m()` where `svc` is a class field or constructor parameter property with a named type annotation:
 * resolves `m` on that type (interface members included, so dispatch edges carry the call to implementers).
 * Anything else is untyped: nothing is guessed.
 */
function viaTypedReceiver(
  ctx: ClassifyContext,
  file: FileSites,
  site: CallSite,
  cls: Declaration,
): ClassifiedSite {
  const field =
    site.chain.length === 1
      ? file.declarations.find(
          (d) =>
            d.kind === 'property' && d.qualifiedName === `${cls.qualifiedName}.${site.chain[0]}`,
        )
      : undefined;
  if (!field?.typeName) return unresolved(site, 'untyped_any');
  const owner = resolveTypeName(ctx, file, field.typeName);
  if (owner?.kind === 'external') return external(site, 'import');
  if (!owner) return unresolved(site, 'untyped_any');
  const target = memberOf(ctx, owner.path, owner.decl.qualifiedName, site.name ?? '');
  return target ? resolved(site, 'SYNTACTIC', target.id, 'this') : unresolved(site, 'untyped_any');
}

/** Syntactic tier only (no SCIP): also used for changed files at PR time (hybrid strategy). */
export function classifySyntactic(
  ctx: ClassifyContext,
  file: FileSites,
  site: CallSite,
): ClassifiedSite {
  if (site.shape === 'eval') return unresolved(site, 'eval');
  if (site.shape === 'computed' || site.shape === 'iife') return unresolved(site, 'computed_call');

  if (site.rootKind === 'dynamic_import') {
    // `import('x').then(m => …)`: external when the literal specifier is a package.
    if (
      site.importSpecifier !== null &&
      ctx.modules.resolve(site.importSpecifier, file.path).kind === 'external'
    )
      return external(site, 'import');
    return unresolved(site, 'dynamic_import');
  }

  if (site.shape === 'super') {
    const cls = enclosingClass(file, site);
    return cls?.heritage
      ? bindIdentifier(ctx, file, site, cls.heritage, null)
      : unresolved(site, 'unsupported_syntax');
  }

  if (site.rootKind === 'this' || site.rootKind === 'super') {
    // `super.m()` needs the parent's members (semantic tier); rebound or chained `this` has no static type.
    if (site.rootKind === 'super' || site.throughCall || site.thisContext !== 'class')
      return unresolved(site, 'untyped_any');
    const cls = enclosingClass(file, site);
    if (cls && site.chain.length > 0) return viaTypedReceiver(ctx, file, site, cls);
    const target = cls ? memberOf(ctx, file.path, cls.qualifiedName, site.name ?? '') : null;
    return target
      ? resolved(site, 'SYNTACTIC', target.id, 'this')
      : unresolved(site, 'untyped_any');
  }

  if (site.rootKind === 'identifier' && site.rootName !== null) {
    return bindIdentifier(
      ctx,
      file,
      site,
      site.rootName,
      site.shape === 'member' ? (site.chain[0] ?? site.name) : null,
      site.chain.length > 0,
    );
  }
  return unresolved(site, site.throughCall && !site.inError ? 'untyped_any' : 'unsupported_syntax');
}

/** Classifies one site with both tiers: SCIP first, then syntax. */
export function classifySite(
  ctx: ClassifyContext,
  file: FileSites,
  site: CallSite,
): ClassifiedSite {
  if (site.shape === 'eval') return unresolved(site, 'eval');
  const semantic = viaScip(ctx, file, site);
  if (semantic) return semantic;
  const syntactic = classifySyntactic(ctx, file, site);
  if (syntactic.resolution !== 'UNRESOLVED') return syntactic;
  if (
    ctx.semanticSkipped?.has(file.path) &&
    (syntactic.reason === 'untyped_any' || syntactic.reason === 'unsupported_syntax')
  ) {
    return { ...syntactic, reason: 'parse_timeout' };
  }
  if (site.inError) return { ...syntactic, reason: 'unsupported_syntax' };
  return syntactic;
}

/** Classifies every call site in a file, in source order. */
export function classifyFile(ctx: ClassifyContext, file: FileSites): ClassifiedSite[] {
  return file.callSites.map((site) => classifySite(ctx, file, site));
}
