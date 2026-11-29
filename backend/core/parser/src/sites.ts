// Tier 1 (syntax): extracts declarations, imports, exports, call sites and route registrations from a
// tree-sitter tree. Pure; one pass with a TreeCursor (cheap on large files).
import type { Node, Tree } from 'web-tree-sitter';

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
}

export interface ImportBinding {
  local: string;
  /** Exported name in the source module, `default`, or `*` for namespace / CommonJS whole-module bindings. */
  imported: string;
  specifier: string;
  typeOnly: boolean;
}

export interface ExportBinding {
  /** Name visible to importers (`default` for default exports, `*` for `export * from`). */
  exported: string;
  /** Local name, or the name in `source` for re-exports; null for anonymous default exports. */
  local: string | null;
  source: string | null;
}

export type CalleeShape =
  'identifier' | 'member' | 'computed' | 'eval' | 'super' | 'iife' | 'other';
export type RootKind = 'identifier' | 'this' | 'super' | 'dynamic_import' | 'other';

export interface CallSite {
  kind: 'call' | 'new' | 'jsx';
  shape: CalleeShape;
  /** Normalised callee text (whitespace collapsed, ≤ 200 chars). */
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
  span: Span;
  /** Symbol ID of the innermost enclosing declaration, or the file ID for module-level code. */
  enclosing: string;
  inError: boolean;
}

export interface DynamicImport {
  literal: string | null;
  at: Pos;
}

export interface RouteRegistration {
  method: string;
  path: string;
  framework: 'express-like' | 'fastify-route' | 'next-app' | 'next-pages';
  at: Pos;
}

export interface FileSites {
  path: string;
  declarations: Declaration[];
  imports: ImportBinding[];
  exports: ExportBinding[];
  callSites: CallSite[];
  dynamicImports: DynamicImport[];
  routes: RouteRegistration[];
  /** Names bound by function/class declarations in this file → declaration IDs (first wins). */
  functionLike: Map<string, string>;
  /** Other local bindings (parameters, variables, catch clauses, destructuring). */
  valueBindings: Set<string>;
  /** Variables bound to the result of a dynamic `import()`. */
  dynamicImportBindings: Set<string>;
  errorNodes: number;
}

const FUNCTION_VALUES = new Set([
  'arrow_function',
  'function_expression',
  'function',
  'generator_function',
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
}

function findRoot(start: Node | null): RootInfo {
  let n = unwrap(start);
  let throughCall = false;
  let computed = false;
  for (;;) {
    if (!n) return { kind: 'other', node: null, throughCall, computed };
    switch (n.type) {
      case 'identifier':
        return { kind: 'identifier', node: n, throughCall, computed };
      case 'this':
        return { kind: 'this', node: n, throughCall, computed };
      case 'super':
        return { kind: 'super', node: n, throughCall, computed };
      case 'import':
        return { kind: 'dynamic_import', node: n, throughCall, computed };
      case 'member_expression':
        n = unwrap(n.childForFieldName('object'));
        break;
      case 'subscript_expression':
        if (stringValue(n.childForFieldName('index')) === null) computed = true;
        n = unwrap(n.childForFieldName('object'));
        break;
      case 'call_expression':
        throughCall = true;
        n = unwrap(n.childForFieldName('function'));
        break;
      case 'new_expression':
        throughCall = true;
        n = unwrap(n.childForFieldName('constructor'));
        break;
      case 'await_expression':
        n = unwrap(n.namedChild(0));
        break;
      default:
        return { kind: 'other', node: null, throughCall, computed };
    }
  }
}

/** Identifiers bound by a parameter or destructuring pattern. */
function patternNames(n: Node | null): string[] {
  if (!n) return [];
  if (n.type === 'identifier') return [n.text];
  const out: string[] = [];
  for (const d of n.descendantsOfType(['identifier', 'shorthand_property_identifier_pattern'])) {
    // Skip default values (`{ a = b }` binds a, reads b) and property keys of `{ key: alias }`.
    const parent = d.parent;
    if (parent?.type === 'assignment_pattern' && parent.childForFieldName('right')?.equals(d))
      continue;
    if (
      parent?.type === 'object_assignment_pattern' &&
      parent.childForFieldName('right')?.equals(d)
    )
      continue;
    out.push(d.text);
  }
  return out;
}

interface Ctx {
  depth: number;
  qualifiedName: string;
  /** Index into `pending` for declarations; -1 for pure containers. */
  declIndex: number;
  isFunction: boolean;
  isClass: boolean;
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
}

interface PendingSite extends Omit<CallSite, 'enclosing'> {
  enclosingIndex: number;
}

function exportFlags(n: Node): { exported: boolean; isDefault: boolean } {
  const p = n.parent;
  if (p?.type !== 'export_statement') return { exported: false, isDefault: false };
  return { exported: true, isDefault: p.children.some((c) => c.type === 'default') };
}

export function extractSites(path: string, tree: Tree): FileSites {
  const pending: PendingDecl[] = [];
  const sites: PendingSite[] = [];
  const imports: ImportBinding[] = [];
  const exports: ExportBinding[] = [];
  const dynamicImports: DynamicImport[] = [];
  const routes: RouteRegistration[] = [];
  const valueBindings = new Set<string>();
  const dynamicImportBindings = new Set<string>();
  const ctx: Ctx[] = [];
  let errorNodes = 0;

  const qualify = (name: string) => {
    const parent = ctx[ctx.length - 1];
    return parent ? `${parent.qualifiedName}.${name}` : name;
  };
  const insideFunction = () => ctx.some((c) => c.isFunction);
  const enclosingIndex = () => {
    for (let i = ctx.length - 1; i >= 0; i--) if (ctx[i]!.declIndex >= 0) return ctx[i]!.declIndex;
    return -1;
  };
  const declare = (
    node: Node,
    nameNode: Node,
    kind: DeclKind,
    depth: number,
    opts: {
      push: boolean;
      isFunction: boolean;
      isClass?: boolean;
      isSignature?: boolean;
      exportNode?: Node;
    },
  ) => {
    const name = nameNode.text;
    const qualifiedName = qualify(name);
    const flags = exportFlags(opts.exportNode ?? node);
    pending.push({
      name,
      qualifiedName,
      kind,
      ...flags,
      nameAt: pos(nameNode.startPosition),
      span: span(node),
      isSignature: opts.isSignature ?? false,
    });
    if (flags.exported)
      exports.push({ exported: flags.isDefault ? 'default' : name, local: name, source: null });
    if (opts.push)
      ctx.push({
        depth,
        qualifiedName,
        declIndex: pending.length - 1,
        isFunction: opts.isFunction,
        isClass: opts.isClass ?? false,
      });
  };

  const handleImport = (n: Node) => {
    const specifier = stringValue(n.childForFieldName('source'));
    if (specifier === null) return;
    const typeOnly = n.children.some((c) => c.type === 'type');
    const clause = n.namedChildren.find((c) => c.type === 'import_clause');
    if (!clause) return;
    for (const part of clause.namedChildren) {
      if (part.type === 'identifier')
        imports.push({ local: part.text, imported: 'default', specifier, typeOnly });
      else if (part.type === 'namespace_import') {
        const id = part.namedChildren.find((c) => c.type === 'identifier');
        if (id) imports.push({ local: id.text, imported: '*', specifier, typeOnly });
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
      // `export default foo` / `export default <expression>` (declarations are handled on their own nodes).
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
    // CommonJS: const x = require('m') / const { a } = require('m')
    if (
      value?.type === 'call_expression' &&
      value.childForFieldName('function')?.text === 'require'
    ) {
      const spec = stringValue(value.childForFieldName('arguments')?.namedChild(0) ?? null);
      if (spec !== null) {
        if (nameNode.type === 'identifier')
          imports.push({ local: nameNode.text, imported: '*', specifier: spec, typeOnly: false });
        else
          for (const local of patternNames(nameNode))
            imports.push({ local, imported: local, specifier: spec, typeOnly: false });
        return;
      }
    }
    if (nameNode.type !== 'identifier') {
      for (const b of patternNames(nameNode)) valueBindings.add(b);
      return;
    }
    const isFn = value !== null && FUNCTION_VALUES.has(value.type);
    const declaration = n.parent; // lexical_declaration / variable_declaration
    if (isFn) {
      declare(n, nameNode, 'function', depth, {
        push: true,
        isFunction: true,
        ...(declaration ? { exportNode: declaration } : {}),
      });
    } else if (!insideFunction()) {
      declare(n, nameNode, 'variable', depth, {
        push: true,
        isFunction: false,
        ...(declaration ? { exportNode: declaration } : {}),
      });
    } else {
      valueBindings.add(nameNode.text);
    }
  };

  const handleDynamicImport = (call: Node) => {
    const arg = call.childForFieldName('arguments')?.namedChild(0) ?? null;
    dynamicImports.push({ literal: stringValue(arg), at: pos(call.startPosition) });
    let p = call.parent;
    if (p?.type === 'await_expression') p = p.parent;
    if (p?.type === 'variable_declarator')
      for (const b of patternNames(p.childForFieldName('name'))) dynamicImportBindings.add(b);
    const member = call.parent;
    if (
      member?.type === 'member_expression' &&
      member.childForFieldName('property')?.text === 'then'
    ) {
      const fn = member.parent?.childForFieldName('arguments')?.namedChild(0);
      if (fn && FUNCTION_VALUES.has(fn.type)) {
        const params = fn.childForFieldName('parameters') ?? fn.childForFieldName('parameter');
        for (const b of patternNames(params)) dynamicImportBindings.add(b);
      }
    }
  };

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
        });
    } else if (prop === 'route' && first?.type === 'object') {
      let method: string | null = null;
      let url: string | null = null;
      for (const pair of first.namedChildren) {
        if (pair.type !== 'pair') continue;
        const key = pair.childForFieldName('key')?.text.replace(/['"]/g, '');
        const v = stringValue(pair.childForFieldName('value'));
        if (key === 'method') method = v;
        if (key === 'url' || key === 'path') url = v;
      }
      if (url?.startsWith('/'))
        routes.push({
          method: (method ?? 'ANY').toUpperCase(),
          path: url,
          framework: 'fastify-route',
          at: pos(call.startPosition),
        });
    }
  };

  const recordSite = (node: Node, kind: CallSite['kind'], calleeNode: Node | null) => {
    const fn = unwrap(calleeNode);
    if (!fn) return;
    const base = {
      kind,
      callee: normalise(fn.text),
      span: span(node),
      enclosingIndex: enclosingIndex(),
      inError: node.hasError,
    };
    const rootOf = (r: RootInfo) => ({
      rootKind: r.kind,
      rootName: r.kind === 'identifier' ? r.node!.text : null,
      rootAt: r.node && r.kind === 'identifier' ? pos(r.node.startPosition) : null,
      throughCall: r.throughCall,
    });
    switch (fn.type) {
      case 'identifier': {
        const isEval = fn.text === 'eval' || fn.text === 'Function';
        sites.push({
          ...base,
          shape: isEval ? 'eval' : 'identifier',
          nameAt: pos(fn.startPosition),
          name: fn.text,
          rootKind: 'identifier',
          rootName: fn.text,
          rootAt: pos(fn.startPosition),
          throughCall: false,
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
          shape: r.computed ? 'computed' : 'member',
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
            nameAt: { line: index.startPosition.row, col: index.startPosition.column + 1 },
            name: literal,
            ...rootOf(r),
          });
        } else {
          sites.push({
            ...base,
            shape: 'computed',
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
          nameAt: pos(fn.startPosition),
          name: 'super',
          rootKind: 'super',
          rootName: null,
          rootAt: null,
          throughCall: false,
        });
        return;
      case 'arrow_function':
      case 'function_expression':
      case 'function':
        sites.push({
          ...base,
          shape: 'iife',
          nameAt: pos(fn.startPosition),
          name: null,
          rootKind: 'other',
          rootName: null,
          rootAt: null,
          throughCall: false,
        });
        return;
      default: {
        const r = findRoot(fn);
        sites.push({
          ...base,
          shape: 'other',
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
            });
            ctx.push({
              depth,
              qualifiedName: qualify('default'),
              declIndex: pending.length - 1,
              isFunction: !isClass,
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
            isFunction: true,
            isSignature: n.type === 'function_signature',
          });
        return;
      }
      case 'class_declaration':
      case 'abstract_class_declaration':
      case 'class': {
        const name = n.childForFieldName('name');
        if (name)
          declare(n, name, 'class', depth, { push: true, isFunction: false, isClass: true });
        return;
      }
      case 'interface_declaration': {
        const name = n.childForFieldName('name');
        if (name) declare(n, name, 'interface', depth, { push: true, isFunction: false });
        return;
      }
      case 'type_alias_declaration': {
        const name = n.childForFieldName('name');
        if (name) declare(n, name, 'type', depth, { push: false, isFunction: false });
        return;
      }
      case 'enum_declaration': {
        const name = n.childForFieldName('name');
        if (name) declare(n, name, 'enum', depth, { push: false, isFunction: false });
        return;
      }
      case 'internal_module':
      case 'module': {
        const name = n.childForFieldName('name');
        if (name) declare(n, name, 'namespace', depth, { push: true, isFunction: false });
        return;
      }
      case 'method_definition':
      case 'abstract_method_signature':
      case 'method_signature': {
        const name = n.childForFieldName('name');
        if (name)
          declare(n, name, 'method', depth, {
            push: n.type === 'method_definition',
            isFunction: true,
            isSignature: n.type !== 'method_definition' && n.type !== 'abstract_method_signature',
          });
        return;
      }
      case 'public_field_definition':
      case 'property_signature': {
        const name = n.childForFieldName('name');
        const value = unwrap(n.childForFieldName('value'));
        const isFn = value !== null && FUNCTION_VALUES.has(value.type);
        if (name)
          declare(n, name, isFn ? 'method' : 'property', depth, {
            push: n.type === 'public_field_definition',
            isFunction: isFn,
          });
        return;
      }
      case 'variable_declarator':
        handleVariableDeclarator(n, depth);
        return;
      case 'formal_parameters':
        for (const p of n.namedChildren)
          for (const b of patternNames(p.childForFieldName('pattern') ?? p)) valueBindings.add(b);
        return;
      case 'arrow_function': {
        const single = n.childForFieldName('parameter');
        if (single) valueBindings.add(single.text);
        return;
      }
      case 'catch_clause':
        for (const b of patternNames(n.childForFieldName('parameter'))) valueBindings.add(b);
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
        return;
    }
  };

  const cursor = tree.walk();
  let depth = 0;
  for (;;) {
    while (ctx.length > 0 && ctx[ctx.length - 1]!.depth >= depth) ctx.pop();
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
    if (d.isSignature) {
      const firstSig = pending.findIndex(
        (o) => o.isSignature && o.qualifiedName === d.qualifiedName && o.kind === d.kind,
      );
      return firstSig === i;
    }
    if (d.kind === 'method') {
      const first = pending.findIndex(
        (o) => o.kind === 'method' && o.qualifiedName === d.qualifiedName && !o.isSignature,
      );
      return first === i;
    }
    return true;
  });
  const kept = pending.filter((_, i) => keep[i]);
  const ids = assignSymbolIds(path, kept);
  const idByPendingIndex = new Map<number, string>();
  {
    let k = 0;
    pending.forEach((d, i) => {
      if (keep[i]) {
        idByPendingIndex.set(i, ids[k]!);
        k += 1;
      } else {
        const twin = pending.findIndex(
          (o, j) => keep[j] && o.qualifiedName === d.qualifiedName && o.kind === d.kind,
        );
        if (twin >= 0) idByPendingIndex.set(i, idByPendingIndex.get(twin) ?? fileSymbolId(path));
      }
    });
  }
  const declarations: Declaration[] = kept.map((d, i) => ({
    id: ids[i]!,
    name: d.name,
    qualifiedName: d.qualifiedName,
    kind: d.kind,
    exported: d.exported,
    isDefault: d.isDefault,
    nameAt: d.nameAt,
    span: d.span,
  }));

  const functionLike = new Map<string, string>();
  for (const d of declarations) {
    if ((d.kind === 'function' || d.kind === 'class') && !functionLike.has(d.name))
      functionLike.set(d.name, d.id);
  }

  // Next.js file-system routes.
  const app = /(?:^|\/)app\/(.*?)\/?route\.[jt]sx?$/.exec(path);
  if (app) {
    const routePath = `/${app[1]!
      .split('/')
      .filter((s) => s && !/^\(.*\)$/.test(s))
      .join('/')}`;
    for (const e of exports) {
      if (NEXT_METHODS.has(e.exported))
        routes.push({
          method: e.exported,
          path: routePath,
          framework: 'next-app',
          at: { line: 0, col: 0 },
        });
    }
  }
  const pages = /(?:^|\/)pages\/(api\/.*?)(?:\/index)?\.[jt]sx?$/.exec(path);
  if (pages && exports.some((e) => e.exported === 'default')) {
    routes.push({
      method: 'ANY',
      path: `/${pages[1]}`,
      framework: 'next-pages',
      at: { line: 0, col: 0 },
    });
  }

  const callSites: CallSite[] = sites.map(({ enclosingIndex: idx, ...s }) => ({
    ...s,
    enclosing: idx >= 0 ? (idByPendingIndex.get(idx) ?? fileSymbolId(path)) : fileSymbolId(path),
  }));
  routes.sort(
    (a, b) => a.at.line - b.at.line || a.at.col - b.at.col || a.method.localeCompare(b.method),
  );

  return {
    path,
    declarations,
    imports,
    exports,
    callSites,
    dynamicImports,
    routes,
    functionLike,
    valueBindings,
    dynamicImportBindings,
    errorNodes,
  };
}
