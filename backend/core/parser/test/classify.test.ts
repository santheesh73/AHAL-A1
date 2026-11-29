import { describe, expect, it } from 'vitest';

import {
  classifyFile,
  createModuleResolver,
  decodeScipIndex,
  resolveExport,
  type ClassifyContext,
  type FileSites,
} from '../src/index.js';
import { sitesOf } from './helpers.js';
import { scipBytes, sym } from './scip-fixture.js';

const A = `export function helper() {}
export default class Store { static create() {} save() {} handler: () => void; }
export const api = { list() {} };
export const notCallable = 1;`;

const BARREL = `export { helper } from './a';
export * from './c';
export { default as Store } from './a';
import { api } from './a';
export { api };`;

const C = 'export function fromC() {}';

const B = `import Store, { helper, api } from './a';
import * as lib from './a';
import * as barrel from './barrel';
import { fromC, Store as S2 } from './barrel';
import React from 'react';
import { ghost } from './missing';
import { notCallable } from './a';
export class Svc extends Base {
  constructor(dep: Dep) { super(); }
  run(x: any, cb: () => void) {
    helper(); lib.helper(); Store.create(); api.list(); React.useState();
    this.run(); this.nope(); x.go(); console.log(); undeclared(); cb();
    obj[k](); eval('1'); (() => 1)(); f()(); (c ? p : q)(); helper().then(); ghost();
    local(); Local.make(); thing.m(); fromC(); barrel.fromC(); S2.create(); notCallable();
    [1].map(function () { this.run(); });
    this.handler();
    super.run();
  }
  handler = () => this.run();
}
function local() {}
class Local { static make() {} }
const thing = 1;
const lazy = await import('./a');
lazy.helper();
const dyn = await import(name);
dyn.x();
import('react').then((m) => m.useState());
`;

const SHADOW = `import { helper } from './a';
[1].map((helper) => helper());
function outer() { function inner() {} inner(); }
function other() { inner(); }
class E extends Error { constructor() { super('x'); } }
class R extends React.Component { constructor(p) { super(p); } }
import React from 'react';`;

async function snapshot(): Promise<{ files: Map<string, FileSites>; ctx: ClassifyContext }> {
  const files = new Map<string, FileSites>();
  for (const [path, text] of [
    ['src/a.ts', A],
    ['src/barrel.ts', BARREL],
    ['src/c.ts', C],
    ['src/b.ts', B],
    ['src/shadow.ts', SHADOW],
  ] as const) {
    files.set(path, await sitesOf(path, text));
  }
  const ctx: ClassifyContext = {
    scip: null,
    modules: createModuleResolver({ files: [...files.keys()] }),
    files,
  };
  return { files, ctx };
}

const rows = (ctx: ClassifyContext, file: FileSites) => {
  const out = classifyFile(ctx, file);
  return (callee: string, nth = 0) => {
    const hit = out.filter((r) => r.site.callee === callee)[nth];
    if (!hit) throw new Error(`no site ${callee}`);
    return { resolution: hit.resolution, reason: hit.reason, target: hit.target, via: hit.via };
  };
};

describe('classifyFile — syntactic tier only', () => {
  it('resolves imports, namespaces, statics, re-exports and locals', async () => {
    const { files, ctx } = await snapshot();
    const by = rows(ctx, files.get('src/b.ts')!);
    expect(by('helper')).toEqual({
      resolution: 'SYNTACTIC',
      reason: null,
      target: 'src/a.ts#helper',
      via: 'import',
    });
    expect(by('lib.helper')).toMatchObject({ resolution: 'SYNTACTIC', target: 'src/a.ts#helper' });
    expect(by('Store.create')).toMatchObject({
      resolution: 'SYNTACTIC',
      target: 'src/a.ts#Store.create',
    });
    expect(by('api.list')).toMatchObject({ resolution: 'SYNTACTIC', target: 'src/a.ts#api.list' });
    expect(by('fromC')).toMatchObject({ resolution: 'SYNTACTIC', target: 'src/c.ts#fromC' });
    expect(by('barrel.fromC')).toMatchObject({ resolution: 'SYNTACTIC', target: 'src/c.ts#fromC' });
    expect(by('S2.create')).toMatchObject({
      resolution: 'SYNTACTIC',
      target: 'src/a.ts#Store.create',
    });
    expect(by('this.run')).toMatchObject({
      resolution: 'SYNTACTIC',
      target: 'src/b.ts#Svc.run',
      via: 'this',
    });
    expect(by('local')).toMatchObject({
      resolution: 'SYNTACTIC',
      target: 'src/b.ts#local',
      via: 'local',
    });
    expect(by('Local.make')).toMatchObject({
      resolution: 'SYNTACTIC',
      target: 'src/b.ts#Local.make',
    });
    expect(by('lazy.helper')).toMatchObject({ resolution: 'SYNTACTIC', target: 'src/a.ts#helper' });
  });

  it('marks external targets', async () => {
    const { files, ctx } = await snapshot();
    const by = rows(ctx, files.get('src/b.ts')!);
    expect(by('React.useState')).toMatchObject({ resolution: 'EXTERNAL', via: 'import' });
    expect(by('console.log')).toMatchObject({ resolution: 'EXTERNAL', via: 'global' });
    expect(by("import('react').then")).toMatchObject({ resolution: 'EXTERNAL' });
    expect(by('m.useState')).toMatchObject({ resolution: 'EXTERNAL' });
  });

  it('never invents targets: unresolvable bindings are UNRESOLVED with a reason', async () => {
    const { files, ctx } = await snapshot();
    const by = rows(ctx, files.get('src/b.ts')!);
    expect(by('ghost')).toMatchObject({
      resolution: 'UNRESOLVED',
      reason: 'unsupported_syntax',
      target: null,
    });
    expect(by('notCallable')).toMatchObject({ resolution: 'UNRESOLVED', reason: 'computed_call' });
    expect(by('this.nope')).toMatchObject({ resolution: 'UNRESOLVED', reason: 'untyped_any' });
    expect(by('this.handler')).toMatchObject({
      resolution: 'SYNTACTIC',
      target: 'src/b.ts#Svc.handler',
    });
    expect(by('this.run', 1)).toMatchObject({ resolution: 'UNRESOLVED', reason: 'untyped_any' }); // rebound `this`
    expect(by('super.run')).toMatchObject({ resolution: 'UNRESOLVED', reason: 'untyped_any' });
    expect(by('x.go')).toMatchObject({ resolution: 'UNRESOLVED', reason: 'untyped_any' });
    expect(by('cb')).toMatchObject({ resolution: 'UNRESOLVED', reason: 'computed_call' });
    expect(by('undeclared')).toMatchObject({ resolution: 'UNRESOLVED', reason: 'untyped_any' });
    expect(by('obj[k]')).toMatchObject({ resolution: 'UNRESOLVED', reason: 'computed_call' });
    expect(by('eval')).toMatchObject({ resolution: 'UNRESOLVED', reason: 'eval' });
    expect(by('(iife)')).toMatchObject({ resolution: 'UNRESOLVED', reason: 'computed_call' });
    expect(by('f()')).toMatchObject({ resolution: 'UNRESOLVED', reason: 'untyped_any' });
    expect(by('c ? p : q')).toMatchObject({
      resolution: 'UNRESOLVED',
      reason: 'unsupported_syntax',
    });
    expect(by('helper().then')).toMatchObject({ resolution: 'UNRESOLVED', reason: 'untyped_any' });
    expect(by('thing.m')).toMatchObject({ resolution: 'UNRESOLVED', reason: 'untyped_any' });
    expect(by('dyn.x')).toMatchObject({ resolution: 'UNRESOLVED', reason: 'dynamic_import' });
    expect(by('super')).toMatchObject({ resolution: 'UNRESOLVED', reason: 'untyped_any' }); // `Base` is undeclared
  });

  it('respects lexical scope and resolves super() through the heritage clause', async () => {
    const { files, ctx } = await snapshot();
    const by = rows(ctx, files.get('src/shadow.ts')!);
    expect(by('helper')).toMatchObject({ resolution: 'UNRESOLVED', reason: 'computed_call' }); // the parameter
    expect(by('inner', 0)).toMatchObject({
      resolution: 'SYNTACTIC',
      target: 'src/shadow.ts#outer.inner',
    });
    expect(by('inner', 1)).toMatchObject({ resolution: 'UNRESOLVED', reason: 'untyped_any' }); // out of scope
    expect(by('super', 0)).toMatchObject({ resolution: 'EXTERNAL', via: 'global' }); // extends Error
    expect(by('super', 1)).toMatchObject({ resolution: 'EXTERNAL', via: 'import' }); // extends React.Component
  });

  it('labels failures in size-skipped files parse_timeout and syntax errors unsupported_syntax', async () => {
    const { files, ctx } = await snapshot();
    const by = rows({ ...ctx, semanticSkipped: new Set(['src/b.ts']) }, files.get('src/b.ts')!);
    expect(by('x.go')).toMatchObject({ resolution: 'UNRESOLVED', reason: 'parse_timeout' });
    expect(by('obj[k]')).toMatchObject({ reason: 'computed_call' });
    const broken = await sitesOf('src/e.ts', 'function f() { x.go(1 2); }');
    expect(classifyFile(ctx, broken).map((r) => r.reason)).toContain('unsupported_syntax');
    const superless = await sitesOf('src/d.ts', 'function f() { super(); }');
    expect(classifyFile(ctx, superless)[0]).toMatchObject({ reason: 'unsupported_syntax' });
  });

  it('follows re-export chains with a depth bound and cycle guard', async () => {
    const files = new Map<string, FileSites>([
      ['x.ts', await sitesOf('x.ts', "export * from './y';")],
      ['y.ts', await sitesOf('y.ts', "export * from './x';\nexport { z } from 'pkg';")],
    ]);
    const ctx: ClassifyContext = {
      scip: null,
      modules: createModuleResolver({ files: [...files.keys()] }),
      files,
    };
    expect(resolveExport(ctx, 'x.ts', 'nothing')).toBeNull();
    expect(resolveExport(ctx, 'x.ts', 'z')).toEqual({ kind: 'external' });
    expect(resolveExport(ctx, 'missing.ts', 'z')).toBeNull();
  });
});

describe('classifyFile — with SCIP', () => {
  it('SEMANTIC only for in-repo declarations; locals that are values are computed calls; workspace symbols stay in-repo', async () => {
    const { files, ctx } = await snapshot();
    const a = files.get('src/a.ts')!;
    const b = files.get('src/b.ts')!;
    const helperDecl = a.declarations.find((d) => d.id === 'src/a.ts#helper')!;
    const site = (callee: string) => b.callSites.find((s) => s.callee === callee)!;
    const at = (callee: string) =>
      [site(callee).nameAt.line, site(callee).nameAt.col, site(callee).nameAt.col + 3] as [
        number,
        number,
        number,
      ];
    const localDecl = b.declarations.find((d) => d.id === 'src/b.ts#local')!;
    const helperSym = sym('app', 'src/`a.ts`', 'helper().');
    const scip = decodeScipIndex(
      scipBytes({
        'src/a.ts': [
          {
            range: [helperDecl.nameAt.line, helperDecl.nameAt.col, helperDecl.nameAt.col + 6],
            symbol: helperSym,
            definition: true,
          },
        ],
        'src/b.ts': [
          { range: at('helper'), symbol: helperSym },
          { range: at('x.go'), symbol: sym('app', 'src/`thing.ts`', 'Thing#go().') },
          {
            range: at('React.useState'),
            symbol: 'scip-typescript npm react 18.0.0 `index.d.ts`/useState().',
          },
          {
            range: at('eval'),
            symbol: 'scip-typescript npm typescript 5.0.0 lib/`lib.es5.d.ts`/eval().',
          },
          { range: at('local'), symbol: 'local 9' },
          {
            range: [localDecl.nameAt.line, localDecl.nameAt.col, localDecl.nameAt.col + 5],
            symbol: 'local 9',
            definition: true,
          },
          { range: at('cb'), symbol: 'local 2' },
          { range: [9, 18, 20], symbol: 'local 2', definition: true },
          { range: at('fromC'), symbol: 'scip-typescript npm @acme/c 1.0.0 src/`c.ts`/fromC().' },
          {
            range: at('barrel.fromC'),
            symbol: 'scip-typescript npm @acme/c 1.0.0 dist/`index.d.ts`/fromC().',
          },
        ],
        'src/thing.ts': [
          {
            range: [3, 2, 4],
            symbol: sym('app', 'src/`thing.ts`', 'Thing#go().'),
            definition: true,
          },
        ],
      }),
    );
    const by = rows({ ...ctx, scip, workspacePackages: [{ name: '@acme/c', dir: '' }] }, b);
    expect(by('helper')).toEqual({
      resolution: 'SEMANTIC',
      reason: null,
      target: 'src/a.ts#helper',
      via: 'scip',
    });
    expect(by('x.go')).toMatchObject({ resolution: 'SEMANTIC', target: 'src/thing.ts#Thing.go' });
    expect(by('React.useState')).toMatchObject({ resolution: 'EXTERNAL', via: 'scip' });
    expect(by('eval')).toMatchObject({ resolution: 'UNRESOLVED', reason: 'eval' });
    expect(by('local')).toMatchObject({
      resolution: 'SEMANTIC',
      target: 'src/b.ts#local',
      via: 'scip-local',
    });
    expect(by('cb')).toMatchObject({ resolution: 'UNRESOLVED', reason: 'computed_call' });
    expect(by('fromC')).toMatchObject({ resolution: 'SEMANTIC', target: 'src/c.ts#fromC' });
    expect(by('barrel.fromC')).toMatchObject({
      resolution: 'UNRESOLVED',
      reason: 'unsupported_syntax',
    });
    expect(by('lib.helper')).toMatchObject({ resolution: 'SYNTACTIC' }); // no occurrence → syntactic tier
  });

  it('follows imports that SCIP could only label as locals (module not resolvable without dependencies)', async () => {
    const { files, ctx } = await snapshot();
    const b = files.get('src/b.ts')!;
    const occ = (callee: string, symbol: string) => {
      const s = b.callSites.find((c) => c.callee === callee)!;
      return {
        range: [s.nameAt.line, s.nameAt.col, s.nameAt.col + 1] as [number, number, number],
        symbol,
      };
    };
    const scip = decodeScipIndex(
      scipBytes({
        'src/b.ts': [
          occ('helper', 'local 4'),
          occ('lib.helper', 'local 5'),
          occ('React.useState', 'local 6'),
          occ('cb', 'local 7'),
        ],
      }),
    );
    const by = rows({ ...ctx, scip }, b);
    expect(by('helper')).toMatchObject({ resolution: 'SYNTACTIC', target: 'src/a.ts#helper' });
    expect(by('lib.helper')).toMatchObject({ resolution: 'SYNTACTIC', target: 'src/a.ts#helper' });
    expect(by('React.useState')).toMatchObject({ resolution: 'EXTERNAL', via: 'import' });
    expect(by('cb')).toMatchObject({ resolution: 'UNRESOLVED', reason: 'computed_call' });
  });
});
