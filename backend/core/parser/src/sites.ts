// Tier 1 (syntax): extracts declarations, imports, exports, call sites, lexical bindings and route
// registrations from a tree-sitter tree. Pure; one pass with a TreeCursor (cheap on large files).
import type { Node, Tree } from 'web-tree-sitter';

import { compareStrings } from './order.js';
import { assignSymbolIds, fileSymbolId, type DeclKind } from './symbol-id.js';

export interface Pos {
  line: number;
  col: number;
}

export interface Span {
  start: Pos;
  end: Pos;
}

export interface Declaration {
  id: string;
  name: string;
  qualifiedName: string;
  kind: DeclKind;
  exported: boolean;
  isDefault: boolean;
  /** Position of the name token (matches SCIP definition occurrences). */
  nameAt: Pos;
  span: Span;
  /** For classes: the root identifier of the `extends` clause (`Base` in `extends Base`, `React` in `extends React.Component`). */
  heritage: string | null;
  /**
   * Root identifiers of the types a class `implements` or an interface `extends` (`Repo` in `Repo<User>`);
   * sorted by position. Used for interface dispatch edges.
   */
  implements: string[];
  /** For properties (class fields and constructor parameter properties): root identifier of the type annotation. */
  typeName: string | null;
}

export interface ImportBinding {
  local: string;
  /** Exported name in the source module, `default`, or `*` for namespace / CommonJS whole-module bindings. */
  imported: string;
  specifier: string;
  typeOnly: boolean;
  /** Start of the import statement (or `require` call). */
  at: Pos;
}

export interface ExportBinding {
  /** Name visible to importers (`default` for default exports, `*` for `export * from`). */
  exported: string;
  /** Local name, or the name in `source` for re-exports; null for anonymous default exports. */
  local: string | null;
  source: string | null;
}

/**
 * A lexical binding. `scope` is the span of the function/catch clause that owns it (null = module scope);
 * lookups pick the innermost binding whose scope contains the use, so parameters shadow imports.
 */
export interface Binding {
  name: string;
  kind: 'function' | 'class' | 'value' | 'dynamic_import';
  scope: Span | null;
  /** Declaration ID for function/class bindings. */
  declId: string | null;
  /** For `dynamic_import`: the literal module specifier, or null when computed. */
  specifier: string | null;
}

export type CalleeShape =
  'identifier' | 'member' | 'computed' | 'eval' | 'super' | 'iife' | 'other';
export type RootKind = 'identifier' | 'this' | 'super' | 'dynamic_import' | 'other';

export interface CallSite {
  kind: 'call' | 'new' | 'jsx';
  shape: CalleeShape;
  /**
   * Normalised callee text (≤ 200 chars) — in memory only, used as a line-independent key. It is source
   * text, so it is never persisted or written to reports (hard rule 9).
   */
  callee: string;
  /** The token naming the callee (identifier or property) — where SCIP puts the reference occurrence. */
  nameAt: Pos;
  /** Final name segment (`b` in `a.b()`), or null for computed/other shapes. */
  name: string | null;
  rootKind: RootKind;
  /** Identifier at the root of a member chain (`a` in `a.b().c()`), if any. */
  rootName: string | null;
  rootAt: Pos | null;
  /** True when the chain passes through a call (`a().b()`), so the receiver type comes from a return value. */
  throughCall: boolean;
  /**
   * Property names between the root and `name` for plain member chains (`['svc']` for `this.svc.m()`); empty for
   * `a()` and `a.m()`. Only set for `member` shapes without computed segments.
   */
  chain: string[];
  /** What `this` refers to here: the enclosing class, a rebinding `function`, or nothing. */
  thisContext: 'class' | 'rebound' | 'none';
  /** For dynamic-import roots (`import('x').then`): the literal specifier, if any. */
  importSpecifier: string | null;
  span: Span;
  /** Symbol ID of the innermost enclosing declaration, or the file ID for module-level code. */
  enclosing: string;
  inError: boolean;
}

export interface DynamicImport {
  literal: string | null;
  at: Pos;
  /** Symbol ID of the innermost enclosing declaration, or the file ID for module-level code. */
  enclosing: string;
}

/** An identifier passed to a route registration (`list` in `app.get('/x', list)`, `ctl` + `list` for `ctl.list`). */
export interface RouteHandlerRef {
  /** Root identifier (`ctl` in `ctl.list`). */
  root: string;
  /** Final name segment (`list`); equals `root` for a plain identifier. */
  name: string;
  at: Pos;
}

export interface RouteRegistration {
  method: string;
  path: string;
  framework: 'express-like' | 'fastify-route' | 'next-app' | 'next-pages';
  at: Pos;
  /** Extent of the registration (the call expression); for file-convention routes, the line 0 origin. */
  span: Span;
  /** Identifier / member arguments after the path (handlers and middleware), in argument order. */
  handlers: RouteHandlerRef[];
}

export interface FileSites {
  path: string;
  declarations: Declaration[];
  imports: ImportBinding[];
  exports: ExportBinding[];
  callSites: CallSite[];
  dynamicImports: DynamicImport[];
  routes: RouteRegistration[];
  bindings: Binding[];
  errorNodes: number;
}

const FUNCTION_VALUES = new Set([
  'arrow_function',
  'function_expression',
  'function',
  'generator_function',
]);
const SCOPE_NODES = new Set([
  'function_declaration',
  'generator_function_declaration',
  'function_expression',
  'function',
  'generator_function',
  'arrow_function',
  'method_definition',
]);
const WRAPPERS = new Set([
  'parenthesized_expression',
  'non_null_expression',
  'as_expression',
  'satisfies_expression',
  'type_assertion',
]);
const HTTP_METHODS = new Set(['get', 'post', 'put', 'patch', 'delete', 'options', 'head', 'all']);
const NEXT_METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD']);

const pos = (p: { row: number; column: number }): Pos => ({ line: p.row, col: p.column });
const span = (n: Node): Span => ({ start: pos(n.startPosition), end: pos(n.endPosition) });
const normalise = (text: string) => text.replace(/\s+/g, ' ').slice(0, 200);
const stringValue = (n: Node | null): string | null => {
  if (!n || (n.type !== 'string' && n.type !== 'template_string')) return null;
  if (
    n.type === 'template_string' &&
    n.namedChildren.some((c) => c.type === 'template_substitution')
  )
    return null;
  return n.text.slice(1, -1);
};

const comparePos = (a: Pos, b: Pos) => a.line - b.line || a.col - b.col;
/** True when `at` lies inside `s` (inclusive start, exclusive end). */
export const spanContains = (s: Span, at: Pos) =>
  comparePos(s.start, at) <= 0 && comparePos(at, s.end) < 0;

function unwrap(n: Node | null): Node | null {
  let cur = n;
  while (cur && WRAPPERS.has(cur.type)) cur = cur.namedChild(0);
  return cur;
}

interface RootInfo {
  kind: RootKind;
  node: Node | null;
  throughCall: boolean;
  computed: boolean;
  importSpecifier: string | null;
}

function findRoot(start: Node | null): RootInfo {
  let n = unwrap(start);
  let throughCall = false;
  let computed = false;
  for (;;) {
    if (!n) return { kind: 'other', node: null, throughCall, computed, importSpecifier: null };
    switch (n.type) {
      case 'identifier':
        return { kind: 'identifier', node: n, throughCall, computed, importSpecifier: null };
      case 'this':
        return { kind: 'this', node: n, throughCall, computed, importSpecifier: null };
      case 'super':
        return { kind: 'super', node: n, throughCall, computed, importSpecifier: null };
      case 'member_expression':
        n = unwrap(n.childForFieldName('object'));
        break;
      case 'subscript_expression':
        if (stringValue(n.childForFieldName('index')) === null) computed = true;
        n = unwrap(n.childForFieldName('object'));
        break;
      case 'call_expression': {
        const fn = unwrap(n.childForFieldName('function'));
        if (fn?.type === 'import') {
          const spec = stringValue(n.childForFieldName('arguments')?.namedChild(0) ?? null);
          return { kind: 'dynamic_import', node: fn, throughCall, computed, importSpecifier: spec };
        }
        throughCall = true;
        n = fn;
        break;
      }
      case 'new_expression':
        throughCall = true;
        n = unwrap(n.childForFieldName('constructor'));
        break;
      case 'await_expression':
        n = unwrap(n.namedChild(0));
        break;
      default:
        return { kind: 'other', node: null, throughCall, computed, importSpecifier: null };
    }
  }
}

/** Property names between a member chain's root and its last segment (`a.b.c` → ['b']), root first. */
function chainOf(object: Node | null): string[] {
  const out: string[] = [];
  let n = unwrap(object);
  while (n?.type === 'member_expression') {
    const prop = n.childForFieldName('property');
    if (prop) out.push(prop.text);
    n = unwrap(n.childForFieldName('object'));
  }
  return out.reverse();
}

/** Root identifier of a type annotation node (`: Repo<User>` → `Repo`). */
function annotationType(annotation: Node | null): string | null {
  const t = annotation?.namedChild(0);
  return t ? typeRoot(t) : null;
}

/** Identifiers bound by a parameter or destructuring pattern. */
function patternNames(n: Node | null): string[] {
  if (!n) return [];
  if (n.type === 'identifier') return [n.text];
  const out: string[] = [];
  for (const d of n.descendantsOfType(['identifier', 'shorthand_property_identifier_pattern'])) {
    // Skip default values (`{ a = b }` binds a, reads b) and type annotations.
    const parent = d.parent;
    if (parent?.type === 'assignment_pattern' && parent.childForFieldName('right')?.equals(d))
      continue;
    if (
      parent?.type === 'object_assignment_pattern' &&
      parent.childForFieldName('right')?.equals(d)
    )
      continue;
    let inType = false;
    for (let p = d.parent; p && !p.equals(n); p = p.parent)
      if (p.type === 'type_annotation') inType = true;
    if (!inType) out.push(d.text);
  }
  return out;
}

/** `{ a, b: c }` in `const { a, b: c } = require('m')` → [[a, a], [b, c]] (imported, local). */
function destructuredPairs(n: Node): [string, string][] {
  const out: [string, string][] = [];
  for (const child of n.namedChildren) {
    if (child.type === 'shorthand_property_identifier_pattern') out.push([child.text, child.text]);
    else if (child.type === 'pair_pattern') {
      const key = child.childForFieldName('key');
      const value = child.childForFieldName('value');
      if (key && value?.type === 'identifier')
        out.push([key.text.replace(/['"]/g, ''), value.text]);
    }
  }
  return out;
}

interface Ctx {
  depth: number;
  qualifiedName: string;
  /** Index into `pending` for declarations; -1 for pure containers. */
  declIndex: number;
  isClass: boolean;
}

interface Scope {
  depth: number;
  span: Span;
  /** Arrow functions keep the outer `this`; everything else rebinds it (methods bind it to the class). */
  thisKind: 'arrow' | 'method' | 'function';
}

interface PendingDecl {
  name: string;
  qualifiedName: string;
  kind: DeclKind;
  exported: boolean;
  isDefault: boolean;
  nameAt: Pos;
  span: Span;
  isSignature: boolean;
  heritage: string | null;
  implements: string[];
  typeName: string | null;
  scope: Span | null;
}

interface PendingSite extends Omit<CallSite, 'enclosing'> {
  enclosingIndex: number;
}

interface PendingBinding extends Omit<Binding, 'declId'> {
  declIndex: number;
}

function exportFlags(n: Node): { exported: boolean; isDefault: boolean } {
  const p = n.parent;
  if (p?.type !== 'export_statement') return { exported: false, isDefault: false };
  return { exported: true, isDefault: p.children.some((c) => c.type === 'default') };
}

function typeRoot(n: Node): string | null {
  if (n.type === 'type_identifier' || n.type === 'identifier') return n.text;
  if (n.type === 'generic_type') {
    const name = n.childForFieldName('name') ?? n.namedChild(0);
    return name ? typeRoot(name) : null;
  }
  if (n.type === 'nested_type_identifier') {
    const mod = n.childForFieldName('module') ?? n.namedChild(0);
    return mod ? typeRoot(mod) : null;
  }
  return null;
}

/** Types named by `implements` (class) or `extends` (interface); other node kinds yield none. */
function implementsOf(node: Node): string[] {
  const out: string[] = [];
  const collect = (clause: Node | undefined) => {
    for (const t of clause?.namedChildren ?? []) {
      const r = typeRoot(t);
      if (r) out.push(r);
    }
  };
  if (node.type === 'interface_declaration') {
    collect(node.namedChildren.find((c) => c.type === 'extends_type_clause'));
  } else {
    const heritage = node.namedChildren.find((c) => c.type === 'class_heritage');
    collect(heritage?.namedChildren.find((c) => c.type === 'implements_clause'));
  }
  return out;
}

function heritageOf(cls: Node): string | null {
  const heritage = cls.namedChildren.find((c) => c.type === 'class_heritage');
  const ext = heritage?.namedChildren.find((c) => c.type === 'extends_clause');
  const value = ext?.childForFieldName('value') ?? ext?.namedChild(0) ?? null;
  const root = findRoot(value);
  return root.kind === 'identifier' ? root.node!.text : null;
}

export function extractSites(path: string, tree: Tree): FileSites {
  const pending: PendingDecl[] = [];
  const sites: PendingSite[] = [];
  const imports: ImportBinding[] = [];
  const exports: ExportBinding[] = [];
  const dynamicImports: (Omit<DynamicImport, 'enclosing'> & { enclosingIndex: number })[] = [];
  const routes: RouteRegistration[] = [];
  const bindings: PendingBinding[] = [];
  const ctx: Ctx[] = [];
  const scopes: Scope[] = [];
  let errorNodes = 0;

  const qualify = (name: string) => {
    const parent = ctx[ctx.length - 1];
    return parent ? `${parent.qualifiedName}.${name}` : name;
  };
  const currentScope = (): Span | null => scopes[scopes.length - 1]?.span ?? null;
  const enclosingIndex = () => {
    for (let i = ctx.length - 1; i >= 0; i--) if (ctx[i]!.declIndex >= 0) return ctx[i]!.declIndex;
    return -1;
  };
  const thisContext = (): CallSite['thisContext'] => {
    for (let i = scopes.length - 1; i >= 0; i--) {
      const s = scopes[i]!;
      if (s.thisKind === 'method') return 'class';
      if (s.thisKind === 'function') return 'rebound';
    }
    // Class field initialisers (`handler = () => this.x()`) bind `this` to the instance.
    return ctx.some((c) => c.isClass) ? 'class' : 'none';
  };
  const addBinding = (
    name: string,
    kind: Binding['kind'],
    scope: Span | null,
    declIndex = -1,
    specifier: string | null = null,
  ) => bindings.push({ name, kind, scope, declIndex, specifier });

  const declare = (
    node: Node,
    nameNode: Node,
    kind: DeclKind,
    depth: number,
    opts: {
      push: boolean;
      isClass?: boolean;
      isSignature?: boolean;
      exportNode?: Node;
      heritage?: string | null;
      implementsTypes?: string[];
      typeName?: string | null;
      bind?: Binding['kind'];
    },
  ) => {
    const name = nameNode.text;
    const qualifiedName = qualify(name);
    const flags = exportFlags(opts.exportNode ?? node);
    // Function declarations are hoisted: they are visible in the scope that contains them.
    const scope = currentScope();
    pending.push({
      name,
      qualifiedName,
      kind,
      ...flags,
      nameAt: pos(nameNode.startPosition),
      span: span(node),
      isSignature: opts.isSignature ?? false,
      heritage: opts.heritage ?? null,
      implements: opts.implementsTypes ?? [],
      typeName: opts.typeName ?? null,
      scope,
    });
    if (flags.exported && ctx.length === 0)
      exports.push({ exported: flags.isDefault ? 'default' : name, local: name, source: null });
    if (opts.bind && ctx.every((c) => !c.isClass))
      addBinding(name, opts.bind, scope, pending.length - 1);
    if (opts.push)
      ctx.push({
        depth,
        qualifiedName,
        declIndex: pending.length - 1,
        isClass: opts.isClass ?? false,
      });
  };

  /** `constructor(private svc: Svc)` declares a property `Class.svc` typed `Svc`. */
  const declareParameterProperties = (ctor: Node) => {
    const cls = ctx[ctx.length - 2];
    if (!cls?.isClass) return;
    for (const param of ctor.childForFieldName('parameters')?.namedChildren ?? []) {
      if (param.type !== 'required_parameter' && param.type !== 'optional_parameter') continue;
      const isProperty =
        param.namedChildren.some(
          (c) => c.type === 'accessibility_modifier' || c.type === 'override_modifier',
        ) || param.children.some((c) => c.type === 'readonly');
      const pattern = param.childForFieldName('pattern');
      if (!isProperty || pattern?.type !== 'identifier') continue;
      pending.push({
        name: pattern.text,
        qualifiedName: `${cls.qualifiedName}.${pattern.text}`,
        kind: 'property',
        exported: false,
        isDefault: false,
        nameAt: pos(pattern.startPosition),
        span: span(param),
        isSignature: false,
        heritage: null,
        implements: [],
        typeName: annotationType(param.childForFieldName('type')),
        scope: currentScope(),
      });
    }
  };

  const handleImport = (n: Node) => {
    const requireClause = n.namedChildren.find((c) => c.type === 'import_require_clause');
    if (requireClause) {
      // `import fs = require('fs')`
      const id = requireClause.namedChildren.find((c) => c.type === 'identifier');
      const spec = stringValue(
        requireClause.childForFieldName('source') ??
          requireClause.namedChildren.find((c) => c.type === 'string') ??
          null,
      );
      if (id && spec !== null)
        imports.push({
          local: id.text,
          imported: '*',
          specifier: spec,
          typeOnly: false,
          at: pos(n.startPosition),
        });
      return;
    }
    const specifier = stringValue(n.childForFieldName('source'));
    if (specifier === null) return;
    const typeOnly = n.children.some((c) => c.type === 'type');
    const clause = n.namedChildren.find((c) => c.type === 'import_clause');
    if (!clause) return;
    for (const part of clause.namedChildren) {
      if (part.type === 'identifier')
        imports.push({
          local: part.text,
          imported: 'default',
          specifier,
          typeOnly,
          at: pos(n.startPosition),
        });
      else if (part.type === 'namespace_import') {
        const id = part.namedChildren.find((c) => c.type === 'identifier');
        if (id)
          imports.push({
            local: id.text,
            imported: '*',
            specifier,
            typeOnly,
            at: pos(n.startPosition),
          });
      } else if (part.type === 'named_imports') {
        for (const spec of part.namedChildren) {
          if (spec.type !== 'import_specifier') continue;
          const name = spec.childForFieldName('name');
          const alias = spec.childForFieldName('alias');
          if (!name) continue;
          const specTypeOnly = typeOnly || spec.children.some((c) => c.type === 'type');
          imports.push({
            local: (alias ?? name).text,
            imported: name.text,
            specifier,
            typeOnly: specTypeOnly,
            at: pos(n.startPosition),
          });
        }
      }
    }
  };

  const handleExport = (n: Node) => {
    const source = stringValue(n.childForFieldName('source'));
    const clause = n.namedChildren.find((c) => c.type === 'export_clause');
    if (clause) {
      for (const spec of clause.namedChildren) {
        if (spec.type !== 'export_specifier') continue;
        const name = spec.childForFieldName('name');
        const alias = spec.childForFieldName('alias');
        if (name) exports.push({ exported: (alias ?? name).text, local: name.text, source });
      }
      return;
    }
    if (source !== null && n.children.some((c) => c.type === '*')) {
      const ns = n.namedChildren.find((c) => c.type === 'namespace_export');
      exports.push({ exported: ns ? ns.text.replace(/^\*\s*as\s*/, '') : '*', local: '*', source });
      return;
    }
    const isDefault = n.children.some((c) => c.type === 'default');
    const value = n.childForFieldName('value');
    if (isDefault && value) {
      exports.push({
        exported: 'default',
        local: value.type === 'identifier' ? value.text : null,
        source: null,
      });
    }
  };

  const handleVariableDeclarator = (n: Node, depth: number) => {
    const nameNode = n.childForFieldName('name');
    const value = unwrap(n.childForFieldName('value'));
    if (!nameNode) return;
    const scope = currentScope();
    // CommonJS: const x = require('m') / const { a, b: c } = require('m')
    if (
      value?.type === 'call_expression' &&
      value.childForFieldName('function')?.text === 'require'
    ) {
      const spec = stringValue(value.childForFieldName('arguments')?.namedChild(0) ?? null);
      if (spec !== null && scopes.length === 0) {
        if (nameNode.type === 'identifier')
          imports.push({
            local: nameNode.text,
            imported: '*',
            specifier: spec,
            typeOnly: false,
            at: pos(n.startPosition),
          });
        else if (nameNode.type === 'object_pattern')
          for (const [imported, local] of destructuredPairs(nameNode))
            imports.push({
              local,
              imported,
              specifier: spec,
              typeOnly: false,
              at: pos(n.startPosition),
            });
        return;
      }
    }
    if (nameNode.type !== 'identifier') {
      for (const b of patternNames(nameNode)) addBinding(b, 'value', scope);
      return;
    }
    const isFn = value !== null && FUNCTION_VALUES.has(value.type);
    const declaration = n.parent; // lexical_declaration / variable_declaration
    if (isFn) {
      declare(n, nameNode, 'function', depth, {
        push: true,
        bind: 'function',
        ...(declaration ? { exportNode: declaration } : {}),
      });
    } else if (scopes.length === 0) {
      // Module- or namespace-level variable: a symbol (its members can be call targets).
      declare(n, nameNode, 'variable', depth, {
        push: true,
        bind: 'value',
        ...(declaration ? { exportNode: declaration } : {}),
      });
    } else {
      addBinding(nameNode.text, 'value', scope);
    }
  };

  const handleDynamicImport = (call: Node) => {
    const arg = call.childForFieldName('arguments')?.namedChild(0) ?? null;
    const literal = stringValue(arg);
    dynamicImports.push({ literal, at: pos(call.startPosition), enclosingIndex: enclosingIndex() });
    let p = call.parent;
    if (p?.type === 'await_expression') p = p.parent;
    if (p?.type === 'variable_declarator')
      for (const b of patternNames(p.childForFieldName('name')))
        addBinding(b, 'dynamic_import', currentScope(), -1, literal);
    const member = call.parent;
    if (
      member?.type === 'member_expression' &&
      member.childForFieldName('property')?.text === 'then'
    ) {
      const fn = member.parent?.childForFieldName('arguments')?.namedChild(0);
      if (fn && FUNCTION_VALUES.has(fn.type)) {
        const params = fn.childForFieldName('parameters') ?? fn.childForFieldName('parameter');
        for (const b of patternNames(params))
          addBinding(b, 'dynamic_import', span(fn), -1, literal);
      }
    }
  };

  const handlerRef = (n: Node | null): RouteHandlerRef | null => {
    const v = unwrap(n);
    if (!v) return null;
    if (v.type === 'identifier') return { root: v.text, name: v.text, at: pos(v.startPosition) };
    if (v.type === 'member_expression') {
      const r = findRoot(v);
      const prop = v.childForFieldName('property');
      if (r.kind === 'identifier' && r.node && prop && !r.throughCall)
        return { root: r.node.text, name: prop.text, at: pos(prop.startPosition) };
    }
    return null;
  };
  const handlerRefs = (args: Node | null | undefined, from: number): RouteHandlerRef[] =>
    (args?.namedChildren ?? [])
      .slice(from)
      .map((a) => handlerRef(a))
      .filter((h): h is RouteHandlerRef => h !== null);

  const handleRoute = (call: Node, fn: Node) => {
    if (fn.type !== 'member_expression') return;
    const prop = fn.childForFieldName('property')?.text ?? '';
    const args = call.childForFieldName('arguments');
    const first = args?.namedChild(0) ?? null;
    if (HTTP_METHODS.has(prop)) {
      const p = stringValue(first);
      if (p?.startsWith('/'))
        routes.push({
          method: prop === 'all' ? 'ANY' : prop.toUpperCase(),
          path: p,
          framework: 'express-like',
          at: pos(call.startPosition),
          span: span(call),
          handlers: handlerRefs(args, 1),
        });
    } else if (prop === 'route' && first?.type === 'object') {
      let method: string | null = null;
      let url: string | null = null;
      const handlers: RouteHandlerRef[] = [];
      for (const pair of first.namedChildren) {
        if (pair.type !== 'pair') continue;
        const key = pair.childForFieldName('key')?.text.replace(/['"]/g, '');
        const v = stringValue(pair.childForFieldName('value'));
        if (key === 'method') method = v;
        if (key === 'url' || key === 'path') url = v;
        if (key === 'handler' || key === 'preHandler' || key === 'onRequest') {
          const h = handlerRef(pair.childForFieldName('value'));
          if (h) handlers.push(h);
        }
      }
      if (url?.startsWith('/'))
        routes.push({
          method: (method ?? 'ANY').toUpperCase(),
          path: url,
          framework: 'fastify-route',
          at: pos(call.startPosition),
          span: span(call),
          handlers,
        });
    }
  };

  const recordSite = (node: Node, kind: CallSite['kind'], calleeNode: Node | null) => {
    const fn = unwrap(calleeNode);
    if (!fn) return;
    const base = {
      kind,
      span: span(node),
      enclosingIndex: enclosingIndex(),
      inError: node.hasError,
      thisContext: thisContext(),
      chain: [] as string[],
    };
    const rootOf = (r: RootInfo) => ({
      rootKind: r.kind,
      rootName: r.kind === 'identifier' ? r.node!.text : null,
      rootAt: r.node && r.kind === 'identifier' ? pos(r.node.startPosition) : null,
      throughCall: r.throughCall,
      importSpecifier: r.importSpecifier,
    });
    switch (fn.type) {
      case 'identifier': {
        const isEval = fn.text === 'eval' || fn.text === 'Function';
        sites.push({
          ...base,
          shape: isEval ? 'eval' : 'identifier',
          callee: fn.text,
          nameAt: pos(fn.startPosition),
          name: fn.text,
          rootKind: 'identifier',
          rootName: fn.text,
          rootAt: pos(fn.startPosition),
          throughCall: false,
          importSpecifier: null,
        });
        return;
      }
      case 'member_expression':
      case 'nested_identifier': {
        const property =
          fn.type === 'member_expression' ? fn.childForFieldName('property') : fn.lastNamedChild;
        const object =
          fn.type === 'member_expression' ? fn.childForFieldName('object') : fn.firstNamedChild;
        const r = findRoot(object);
        if (!property) return;
        sites.push({
          ...base,
          chain: r.computed ? [] : chainOf(object),
          shape: r.computed ? 'computed' : 'member',
          callee: normalise(fn.text),
          nameAt: pos(property.startPosition),
          name: property.text,
          ...rootOf(r),
        });
        return;
      }
      case 'subscript_expression': {
        const index = fn.childForFieldName('index');
        const literal = stringValue(index);
        const r = findRoot(fn.childForFieldName('object'));
        if (literal !== null && index && !r.computed) {
          sites.push({
            ...base,
            shape: 'member',
            callee: normalise(fn.text),
            nameAt: { line: index.startPosition.row, col: index.startPosition.column + 1 },
            name: literal,
            ...rootOf(r),
          });
        } else {
          sites.push({
            ...base,
            shape: 'computed',
            callee: normalise(fn.text),
            nameAt: pos(fn.startPosition),
            name: null,
            ...rootOf(r),
          });
        }
        return;
      }
      case 'super':
        sites.push({
          ...base,
          shape: 'super',
          callee: 'super',
          nameAt: pos(fn.startPosition),
          name: 'super',
          rootKind: 'super',
          rootName: null,
          rootAt: null,
          throughCall: false,
          importSpecifier: null,
        });
        return;
      case 'arrow_function':
      case 'function_expression':
      case 'function':
        // Callee text would be the function body: keep only a placeholder (plus position) as the key.
        sites.push({
          ...base,
          shape: 'iife',
          callee: '(iife)',
          nameAt: pos(fn.startPosition),
          name: null,
          rootKind: 'other',
          rootName: null,
          rootAt: null,
          throughCall: false,
          importSpecifier: null,
        });
        return;
      default: {
        const r = findRoot(fn);
        sites.push({
          ...base,
          shape: 'other',
          callee: normalise(fn.text).slice(0, 80),
          nameAt: pos(fn.startPosition),
          name: null,
          ...rootOf(r),
        });
      }
    }
  };

  const visit = (n: Node, depth: number) => {
    if (n.isError || n.isMissing) errorNodes += 1;
    switch (n.type) {
      case 'import_statement':
        handleImport(n);
        return;
      case 'export_statement':
        handleExport(n);
        if (n.children.some((c) => c.type === 'default')) {
          const decl = n.childForFieldName('declaration') ?? n.childForFieldName('value');
          if (
            decl &&
            (decl.type === 'function_expression' ||
              decl.type === 'class' ||
              decl.type === 'arrow_function' ||
              ((decl.type === 'function_declaration' || decl.type === 'class_declaration') &&
                !decl.childForFieldName('name')))
          ) {
            const isClass = decl.type === 'class' || decl.type === 'class_declaration';
            pending.push({
              name: 'default',
              qualifiedName: qualify('default'),
              kind: isClass ? 'class' : 'function',
              exported: true,
              isDefault: true,
              nameAt: pos(decl.startPosition),
              span: span(decl),
              isSignature: false,
              heritage: isClass ? heritageOf(decl) : null,
              implements: isClass ? implementsOf(decl) : [],
              typeName: null,
              scope: currentScope(),
            });
            ctx.push({
              depth,
              qualifiedName: qualify('default'),
              declIndex: pending.length - 1,
              isClass,
            });
          }
        }
        return;
      case 'function_declaration':
      case 'generator_function_declaration':
      case 'function_signature': {
        const name = n.childForFieldName('name');
        if (name)
          declare(n, name, 'function', depth, {
            push: n.type !== 'function_signature',
            isSignature: n.type === 'function_signature',
            bind: 'function',
          });
        break;
      }
      case 'class_declaration':
      case 'abstract_class_declaration':
      case 'class': {
        const name = n.childForFieldName('name');
        if (name)
          declare(n, name, 'class', depth, {
            push: true,
            isClass: true,
            heritage: heritageOf(n),
            implementsTypes: implementsOf(n),
            bind: 'class',
          });
        return;
      }
      case 'interface_declaration': {
        const name = n.childForFieldName('name');
        if (name)
          declare(n, name, 'interface', depth, { push: true, implementsTypes: implementsOf(n) });
        return;
      }
      case 'type_alias_declaration': {
        const name = n.childForFieldName('name');
        if (name) declare(n, name, 'type', depth, { push: false });
        return;
      }
      case 'enum_declaration': {
        const name = n.childForFieldName('name');
        if (name) declare(n, name, 'enum', depth, { push: false, bind: 'value' });
        return;
      }
      case 'internal_module':
      case 'module': {
        const name = n.childForFieldName('name');
        if (name) declare(n, name, 'namespace', depth, { push: true, bind: 'value' });
        return;
      }
      case 'method_definition':
      case 'abstract_method_signature':
      case 'method_signature': {
        const name = n.childForFieldName('name');
        if (name)
          declare(n, name, 'method', depth, {
            push: n.type === 'method_definition',
            isSignature: n.type !== 'method_definition' && n.type !== 'abstract_method_signature',
          });
        if (name?.text === 'constructor' && n.type === 'method_definition')
          declareParameterProperties(n);
        break;
      }
      case 'public_field_definition':
      case 'property_signature': {
        const name = n.childForFieldName('name');
        const value = unwrap(n.childForFieldName('value'));
        const isFn = value !== null && FUNCTION_VALUES.has(value.type);
        if (name)
          declare(n, name, isFn ? 'method' : 'property', depth, {
            push: n.type === 'public_field_definition',
            typeName: isFn ? null : annotationType(n.childForFieldName('type')),
          });
        return;
      }
      case 'variable_declarator':
        handleVariableDeclarator(n, depth);
        return;
      case 'catch_clause':
        for (const b of patternNames(n.childForFieldName('parameter')))
          addBinding(b, 'value', span(n));
        return;
      case 'call_expression': {
        const fn = unwrap(n.childForFieldName('function'));
        if (fn?.type === 'import') {
          handleDynamicImport(n);
          return;
        }
        if (fn) handleRoute(n, fn);
        recordSite(n, 'call', fn);
        return;
      }
      case 'new_expression':
        recordSite(n, 'new', n.childForFieldName('constructor'));
        return;
      case 'jsx_opening_element':
      case 'jsx_self_closing_element': {
        const name = n.childForFieldName('name');
        if (!name) return;
        if (name.type === 'identifier' && !/^[A-Z]/.test(name.text)) return; // intrinsic element (<div>)
        if (name.type === 'jsx_namespace_name') return;
        recordSite(n, 'jsx', name);
        return;
      }
      default:
        break;
    }
    // Function-like nodes open a scope (after their own name was bound in the outer scope above).
    if (SCOPE_NODES.has(n.type)) {
      const thisKind: Scope['thisKind'] =
        n.type === 'arrow_function'
          ? 'arrow'
          : n.type === 'method_definition'
            ? 'method'
            : 'function';
      scopes.push({ depth, span: span(n), thisKind });
      const own = span(n);
      const params = n.childForFieldName('parameters');
      const single = n.childForFieldName('parameter');
      if (single) addBinding(single.text, 'value', own);
      for (const p of params?.namedChildren ?? [])
        for (const b of patternNames(p.childForFieldName('pattern') ?? p))
          addBinding(b, 'value', own);
    }
  };

  const cursor = tree.walk();
  let depth = 0;
  for (;;) {
    while (ctx.length > 0 && ctx[ctx.length - 1]!.depth >= depth) ctx.pop();
    while (scopes.length > 0 && scopes[scopes.length - 1]!.depth >= depth) scopes.pop();
    visit(cursor.currentNode, depth);
    if (cursor.gotoFirstChild()) {
      depth += 1;
      continue;
    }
    let done = false;
    while (!cursor.gotoNextSibling()) {
      if (!cursor.gotoParent()) {
        done = true;
        break;
      }
      depth -= 1;
    }
    if (done) break;
  }

  // Overload signatures merge into their implementation; accessor pairs (get/set) keep one entry.
  const implemented = new Set(
    pending.filter((d) => !d.isSignature).map((d) => `${d.qualifiedName}\0${d.kind}`),
  );
  const keep = pending.map((d, i) => {
    if (d.isSignature && implemented.has(`${d.qualifiedName}\0${d.kind}`)) return false;
    if (d.isSignature)
      return (
        pending.findIndex(
          (o) => o.isSignature && o.qualifiedName === d.qualifiedName && o.kind === d.kind,
        ) === i
      );
    if (d.kind === 'method')
      return (
        pending.findIndex(
          (o) => o.kind === 'method' && o.qualifiedName === d.qualifiedName && !o.isSignature,
        ) === i
      );
    return true;
  });
  const kept = pending.filter((_, i) => keep[i]);
  const ids = assignSymbolIds(path, kept);
  const idByPendingIndex = new Map<number, string>();
  let k = 0;
  pending.forEach((_, i) => {
    if (keep[i]) idByPendingIndex.set(i, ids[k++]!);
  });
  // Dropped overload signatures / accessor twins point at the kept declaration (second pass: it may come later).
  pending.forEach((d, i) => {
    if (keep[i]) return;
    const twin = pending.findIndex(
      (o, j) => keep[j] && o.qualifiedName === d.qualifiedName && o.kind === d.kind,
    );
    idByPendingIndex.set(i, twin >= 0 ? idByPendingIndex.get(twin)! : fileSymbolId(path));
  });
  const declarations: Declaration[] = kept.map((d, i) => ({
    id: ids[i]!,
    name: d.name,
    qualifiedName: d.qualifiedName,
    kind: d.kind,
    exported: d.exported,
    isDefault: d.isDefault,
    nameAt: d.nameAt,
    span: d.span,
    heritage: d.heritage,
    implements: d.implements,
    typeName: d.typeName,
  }));

  // Next.js file-system routes.
  const app = /(?:^|\/)app\/(.*?)\/?route\.[jt]sx?$/.exec(path);
  if (app) {
    const routePath = `/${app[1]!
      .split('/')
      .filter((s) => s && !/^\(.*\)$/.test(s))
      .join('/')}`;
    for (const e of exports)
      if (NEXT_METHODS.has(e.exported))
        routes.push({
          method: e.exported,
          path: routePath,
          framework: 'next-app',
          at: { line: 0, col: 0 },
          span: { start: { line: 0, col: 0 }, end: { line: 0, col: 0 } },
          handlers: [
            { root: e.local ?? e.exported, name: e.local ?? e.exported, at: { line: 0, col: 0 } },
          ],
        });
  }
  const pages = /(?:^|\/)pages\/(api\/.*?)(?:\/index)?\.[jt]sx?$/.exec(path);
  if (pages && exports.some((e) => e.exported === 'default'))
    routes.push({
      method: 'ANY',
      path: `/${pages[1]}`,
      framework: 'next-pages',
      at: { line: 0, col: 0 },
      span: { start: { line: 0, col: 0 }, end: { line: 0, col: 0 } },
      handlers: [{ root: 'default', name: 'default', at: { line: 0, col: 0 } }],
    });
  routes.sort((a, b) => comparePos(a.at, b.at) || compareStrings(a.method, b.method));

  const callSites: CallSite[] = sites.map(({ enclosingIndex: idx, ...s }) => ({
    ...s,
    enclosing: idx >= 0 ? (idByPendingIndex.get(idx) ?? fileSymbolId(path)) : fileSymbolId(path),
  }));

  return {
    path,
    declarations,
    imports,
    exports,
    callSites,
    dynamicImports: dynamicImports.map(({ enclosingIndex: idx, ...d }) => ({
      ...d,
      enclosing: idx >= 0 ? (idByPendingIndex.get(idx) ?? fileSymbolId(path)) : fileSymbolId(path),
    })),
    routes,
    bindings: bindings.map(({ declIndex, ...b }) => ({
      ...b,
      declId: declIndex >= 0 ? (idByPendingIndex.get(declIndex) ?? null) : null,
    })),
    errorNodes,
  };
}

/** Innermost binding of `name` visible at `at` (lexical scoping; hoisting within a scope). Imports are module-scoped. */
export function lookupBinding(
  file: FileSites,
  name: string,
  at: Pos,
): Binding | ImportBinding | null {
  let best: Binding | null = null;
  for (const b of file.bindings) {
    if (b.name !== name) continue;
    if (b.scope && !spanContains(b.scope, at)) continue;
    if (!best) {
      best = b;
      continue;
    }
    const sameScope =
      (b.scope === null && best.scope === null) ||
      (b.scope !== null &&
        best.scope !== null &&
        comparePos(b.scope.start, best.scope.start) === 0 &&
        comparePos(b.scope.end, best.scope.end) === 0);
    // Same scope: a dynamic-import binding refines the plain variable/parameter binding of the same name.
    if (sameScope) {
      if (b.kind === 'dynamic_import') best = b;
      continue;
    }
    // Otherwise prefer the innermost scope (module scope is outermost).
    if (
      b.scope &&
      (!best.scope ||
        (spanContains(best.scope, b.scope.start) &&
          comparePos(b.scope.start, best.scope.start) >= 0))
    )
      best = b;
  }
  if (best) return best;
  return file.imports.find((i) => i.local === name) ?? null;
}
