import { describe, expect, it } from 'vitest';

import { languageFor } from '../src/index.js';
import { getParser, sitesOf } from './helpers.js';

const SRC = `
import def, { a, b as bee, type T } from './util';
import * as ns from '../lib/ns';
import express from 'express';
const fs = require('fs');
const { join } = require('path');
export function top(x: number) { return a(x) + bee(); }
export default function () { ns.run(); }
export class Svc extends Base {
  constructor() { super(); }
  get v() { return 1 }
  set v(x) {}
  handle(req: any) { this.helper(); req.body.parse(); obj[key](); eval('1'); (() => 1)(); }
  private helper = () => fs.readFileSync('x');
}
interface Props { onClick(): void; label: string }
const Comp = (p: Props) => <Wrapper.Inner onClick={p.onClick}><div/><Btn /></Wrapper.Inner>;
export { Comp as Component };
export * from './other';
function overload(a: string): void;
function overload(a: number): void;
function overload(a: unknown) { new Date(); new Foo.Bar(); }
const app = express();
app.get('/users/:id', (req, res) => res.json({}));
fastify.route({ method: 'POST', url: '/items', handler });
const m = await import('./lazy');
m.go();
import(name).then((mod) => mod.x());
z.string().min(1);
namespace NS { export function inner() {} }
`;

describe('extractSites', () => {
  it('extracts declarations with stable, line-free IDs', async () => {
    const s = await sitesOf('src/app.tsx', SRC);
    expect(s.declarations.map((d) => [d.id, d.kind])).toEqual([
      ['src/app.tsx#top', 'function'],
      ['src/app.tsx#default', 'function'],
      ['src/app.tsx#Svc', 'class'],
      ['src/app.tsx#Svc.constructor', 'method'],
      ['src/app.tsx#Svc.v', 'method'],
      ['src/app.tsx#Svc.handle', 'method'],
      ['src/app.tsx#Svc.helper', 'method'],
      ['src/app.tsx#Props', 'interface'],
      ['src/app.tsx#Props.onClick', 'method'],
      ['src/app.tsx#Props.label', 'property'],
      ['src/app.tsx#Comp', 'function'],
      ['src/app.tsx#overload', 'function'],
      ['src/app.tsx#app', 'variable'],
      ['src/app.tsx#m', 'variable'],
      ['src/app.tsx#NS', 'namespace'],
      ['src/app.tsx#NS.inner', 'function'],
    ]);
    const top = s.declarations[0]!;
    expect(top).toMatchObject({ exported: true, isDefault: false, nameAt: { line: 6, col: 16 } });
    expect(s.declarations[1]).toMatchObject({ exported: true, isDefault: true });
  });

  it('records ES and CommonJS imports, exports and re-exports', async () => {
    const s = await sitesOf('src/app.tsx', SRC);
    expect(s.imports).toContainEqual({
      local: 'bee',
      imported: 'b',
      specifier: './util',
      typeOnly: false,
    });
    expect(s.imports).toContainEqual({
      local: 'T',
      imported: 'T',
      specifier: './util',
      typeOnly: true,
    });
    expect(s.imports).toContainEqual({
      local: 'ns',
      imported: '*',
      specifier: '../lib/ns',
      typeOnly: false,
    });
    expect(s.imports).toContainEqual({
      local: 'fs',
      imported: '*',
      specifier: 'fs',
      typeOnly: false,
    });
    expect(s.imports).toContainEqual({
      local: 'join',
      imported: 'join',
      specifier: 'path',
      typeOnly: false,
    });
    expect(s.exports).toContainEqual({ exported: 'Component', local: 'Comp', source: null });
    expect(s.exports).toContainEqual({ exported: '*', local: '*', source: './other' });
    expect(s.exports).toContainEqual({ exported: 'default', local: null, source: null });
  });

  it('classifies call-site shapes and enclosing symbols', async () => {
    const s = await sitesOf('src/app.tsx', SRC);
    const by = (callee: string) => s.callSites.find((c) => c.callee === callee)!;
    expect(by('a')).toMatchObject({
      kind: 'call',
      shape: 'identifier',
      name: 'a',
      enclosing: 'src/app.tsx#top',
    });
    expect(by('ns.run')).toMatchObject({
      shape: 'member',
      rootName: 'ns',
      enclosing: 'src/app.tsx#default',
    });
    expect(by('super')).toMatchObject({ shape: 'super', enclosing: 'src/app.tsx#Svc.constructor' });
    expect(by('this.helper')).toMatchObject({
      shape: 'member',
      rootKind: 'this',
      enclosing: 'src/app.tsx#Svc.handle',
    });
    expect(by('obj[key]')).toMatchObject({ shape: 'computed' });
    expect(by('eval')).toMatchObject({ shape: 'eval' });
    expect(by('() => 1')).toMatchObject({ shape: 'iife' });
    expect(by('Wrapper.Inner')).toMatchObject({ kind: 'jsx', shape: 'member', name: 'Inner' });
    expect(by('Btn')).toMatchObject({ kind: 'jsx', shape: 'identifier' });
    expect(s.callSites.some((c) => c.callee === 'div')).toBe(false);
    expect(by('Foo.Bar')).toMatchObject({ kind: 'new', shape: 'member' });
    expect(by('z.string().min')).toMatchObject({ rootName: 'z', throughCall: true });
    expect(by('import(name).then')).toMatchObject({ rootKind: 'dynamic_import' });
    expect(by('app.get').enclosing).toBe('src/app.tsx');
  });

  it('finds routes, dynamic imports and their bindings', async () => {
    const s = await sitesOf('src/app.tsx', SRC);
    expect(s.routes.map((r) => [r.method, r.path, r.framework])).toEqual([
      ['GET', '/users/:id', 'express-like'],
      ['POST', '/items', 'fastify-route'],
    ]);
    expect(s.dynamicImports.map((d) => d.literal)).toEqual(['./lazy', null]);
    expect([...s.dynamicImportBindings].sort()).toEqual(['m', 'mod']);
    expect(s.functionLike.get('overload')).toBe('src/app.tsx#overload');
    expect(s.valueBindings.has('req')).toBe(true);
    expect(s.errorNodes).toBe(0);
  });

  it('detects Next.js app-router and pages-router routes', async () => {
    const app = await sitesOf(
      'apps/web/app/(marketing)/api/teams/[id]/route.ts',
      'export async function GET() {}\nexport const POST = async () => {};',
    );
    expect(app.routes.map((r) => `${r.method} ${r.path}`)).toEqual([
      'GET /api/teams/[id]',
      'POST /api/teams/[id]',
    ]);
    const pages = await sitesOf(
      'apps/web/pages/api/book/index.ts',
      'export default function handler() {}',
    );
    expect(pages.routes.map((r) => `${r.method} ${r.path}`)).toEqual(['ANY /api/book']);
  });

  it('handles string-literal subscripts, wrappers and syntax errors', async () => {
    const s = await sitesOf(
      'a.ts',
      "obj['go'](); (x as Y).run(); a!.b(); foo()(); class C { m() { this.n( } }",
    );
    const by = (callee: string) => s.callSites.find((c) => c.callee === callee);
    expect(by("obj['go']")).toMatchObject({
      shape: 'member',
      name: 'go',
      nameAt: { line: 0, col: 5 },
    });
    expect(by('(x as Y).run')).toMatchObject({ shape: 'member', rootName: 'x' });
    expect(by('a!.b')).toMatchObject({ shape: 'member', rootName: 'a' });
    expect(by('foo()')).toMatchObject({ shape: 'other', throughCall: true });
    expect(s.errorNodes).toBeGreaterThan(0);
  });

  it('merges overloads and keeps duplicate names distinct', async () => {
    const s = await sitesOf(
      'd.ts',
      'declare function f(a: string): void;\ndeclare function f(a: number): void;\ninterface X {}\nconst X = 1;\nfunction g() { function h() {} }\nfunction k() { function h() {} }',
    );
    expect(s.declarations.map((d) => d.id)).toEqual([
      'd.ts#f',
      'd.ts#X:interface',
      'd.ts#X:variable',
      'd.ts#g',
      'd.ts#g.h',
      'd.ts#k',
      'd.ts#k.h',
    ]);
  });

  it('picks the grammar by extension and enforces the size budget', async () => {
    expect(languageFor('a.ts')).toBe('typescript');
    expect(languageFor('a.d.ts')).toBe('typescript');
    expect(languageFor('a.mts')).toBe('typescript');
    expect(languageFor('a.tsx')).toBe('tsx');
    expect(languageFor('a.js')).toBe('tsx');
    const parser = await getParser();
    expect(parser.parse('big.ts', 'x'.repeat(1_000_001))).toBeNull();
  });

  it('is deterministic', async () => {
    const a = await sitesOf('src/app.tsx', SRC);
    const b = await sitesOf('src/app.tsx', SRC);
    expect(
      JSON.stringify({
        ...a,
        functionLike: [...a.functionLike],
        valueBindings: [...a.valueBindings],
        dynamicImportBindings: [...a.dynamicImportBindings],
      }),
    ).toBe(
      JSON.stringify({
        ...b,
        functionLike: [...b.functionLike],
        valueBindings: [...b.valueBindings],
        dynamicImportBindings: [...b.dynamicImportBindings],
      }),
    );
  });
});
