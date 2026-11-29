import { describe, expect, it } from 'vitest';

import {
  classifyFile,
  createModuleResolver,
  decodeScipIndex,
  type ClassifyContext,
  type FileSites,
} from '../src/index.js';
import { sitesOf } from './helpers.js';
import { scipBytes, sym } from './scip-fixture.js';

const A = `export function helper() {}
export default class Store { static create() {} save() {} }
export const api = { list() {} };`;

const B = `import Store, { helper, api } from './a';
import * as lib from './a';
import React from 'react';
import { ghost } from './missing';
export class Svc extends Base {
  constructor(dep: Dep) { super(); }
  run(x: any) {
    helper(); lib.helper(); Store.create(); api.list(); React.useState();
    this.run(); this.nope(); x.go(); console.log(); undeclared();
    obj[k](); eval('1'); (() => 1)(); f()(); (c ? p : q)(); helper().then(); ghost();
    local(); Local.make(); thing.m();
  }
}
function local() {}
class Local { static make() {} }
const thing = 1;
const lazy = await import('./a');
lazy.helper();
`;

async function snapshot(): Promise<{ a: FileSites; b: FileSites; ctx: ClassifyContext }> {
  const a = await sitesOf('src/a.ts', A);
  const b = await sitesOf('src/b.ts', B);
  const ctx: ClassifyContext = {
    scip: null,
    modules: createModuleResolver({ files: ['src/a.ts', 'src/b.ts'] }),
    declarations: new Map([
      ['src/a.ts', a.declarations],
      ['src/b.ts', b.declarations],
    ]),
  };
  return { a, b, ctx };
}

const byCallee = (rows: ReturnType<typeof classifyFile>, callee: string) => {
  const hit = rows.find((r) => r.site.callee === callee);
  if (!hit) throw new Error(`no site ${callee}`);
  return { resolution: hit.resolution, reason: hit.reason, target: hit.target, via: hit.via };
};

describe('classifyFile — syntactic tier only', () => {
  it('resolves imports, namespaces, statics, this-calls and locals; marks external and unresolved', async () => {
    const { b, ctx } = await snapshot();
    const rows = classifyFile(ctx, b);
    expect(byCallee(rows, 'helper')).toEqual({
      resolution: 'SYNTACTIC',
      reason: null,
      target: 'src/a.ts#helper',
      via: 'import',
    });
    expect(byCallee(rows, 'lib.helper')).toMatchObject({
      resolution: 'SYNTACTIC',
      target: 'src/a.ts#helper',
    });
    expect(byCallee(rows, 'Store.create')).toMatchObject({
      resolution: 'SYNTACTIC',
      target: 'src/a.ts#Store.create',
    });
    expect(byCallee(rows, 'api.list')).toMatchObject({
      resolution: 'SYNTACTIC',
      target: 'src/a.ts#api.list',
    });
    expect(byCallee(rows, 'React.useState')).toMatchObject({
      resolution: 'EXTERNAL',
      via: 'import',
    });
    expect(byCallee(rows, 'this.run')).toMatchObject({
      resolution: 'SYNTACTIC',
      target: 'src/b.ts#Svc.run',
      via: 'this',
    });
    expect(byCallee(rows, 'this.nope')).toMatchObject({
      resolution: 'UNRESOLVED',
      reason: 'untyped_any',
    });
    expect(byCallee(rows, 'x.go')).toMatchObject({
      resolution: 'UNRESOLVED',
      reason: 'untyped_any',
    });
    expect(byCallee(rows, 'console.log')).toMatchObject({ resolution: 'EXTERNAL', via: 'global' });
    expect(byCallee(rows, 'undeclared')).toMatchObject({
      resolution: 'UNRESOLVED',
      reason: 'untyped_any',
    });
    expect(byCallee(rows, 'obj[k]')).toMatchObject({
      resolution: 'UNRESOLVED',
      reason: 'computed_call',
    });
    expect(byCallee(rows, 'eval')).toMatchObject({ resolution: 'UNRESOLVED', reason: 'eval' });
    expect(byCallee(rows, '() => 1')).toMatchObject({ resolution: 'SYNTACTIC', via: 'local' });
    expect(byCallee(rows, 'f()')).toMatchObject({
      resolution: 'UNRESOLVED',
      reason: 'untyped_any',
    });
    expect(byCallee(rows, 'c ? p : q')).toMatchObject({
      resolution: 'UNRESOLVED',
      reason: 'unsupported_syntax',
    });
    expect(byCallee(rows, 'helper().then')).toMatchObject({
      resolution: 'UNRESOLVED',
      reason: 'untyped_any',
    });
    expect(byCallee(rows, 'ghost')).toMatchObject({ resolution: 'SYNTACTIC', target: null });
    expect(byCallee(rows, 'super')).toMatchObject({ resolution: 'SYNTACTIC', via: 'this' });
    expect(byCallee(rows, 'local')).toMatchObject({
      resolution: 'SYNTACTIC',
      target: 'src/b.ts#local',
      via: 'local',
    });
    expect(byCallee(rows, 'Local.make')).toMatchObject({
      resolution: 'SYNTACTIC',
      target: 'src/b.ts#Local.make',
    });
    expect(byCallee(rows, 'thing.m')).toMatchObject({
      resolution: 'UNRESOLVED',
      reason: 'untyped_any',
    });
    expect(byCallee(rows, 'lazy.helper')).toMatchObject({
      resolution: 'UNRESOLVED',
      reason: 'dynamic_import',
    });
  });

  it('labels failures in semantically skipped files as parse_timeout and syntax errors as unsupported_syntax', async () => {
    const { b, ctx } = await snapshot();
    const rows = classifyFile({ ...ctx, semanticSkipped: new Set(['src/b.ts']) }, b);
    expect(byCallee(rows, 'x.go')).toMatchObject({
      resolution: 'UNRESOLVED',
      reason: 'parse_timeout',
    });
    expect(byCallee(rows, 'obj[k]')).toMatchObject({ reason: 'computed_call' });
    const broken = await sitesOf('src/c.ts', 'function f() { x.go(1 2); }');
    expect(classifyFile(ctx, broken).map((r) => r.reason)).toContain('unsupported_syntax');
    const superless = await sitesOf('src/d.ts', 'function f() { super(); }');
    expect(classifyFile(ctx, superless)[0]).toMatchObject({ reason: 'unsupported_syntax' });
  });
});

describe('classifyFile — with SCIP', () => {
  it('prefers SCIP: in-repo definitions are SEMANTIC, unknown definitions EXTERNAL, locals SEMANTIC', async () => {
    const { a, b, ctx } = await snapshot();
    const helperDecl = a.declarations.find((d) => d.id === 'src/a.ts#helper')!;
    const site = (callee: string) => b.callSites.find((s) => s.callee === callee)!;
    const at = (callee: string) =>
      [site(callee).nameAt.line, site(callee).nameAt.col, site(callee).nameAt.col + 3] as [
        number,
        number,
        number,
      ];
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
          { range: at('x.go'), symbol: sym('app', 'src/`a.ts`', 'Thing#go().') },
          { range: [30, 0, 3], symbol: sym('app', 'src/`a.ts`', 'Thing#go().'), definition: false },
          {
            range: at('React.useState'),
            symbol: 'scip-typescript npm react 18.0.0 `index.d.ts`/useState().',
          },
          {
            range: at('eval'),
            symbol: 'scip-typescript npm typescript 5.0.0 lib/`lib.es5.d.ts`/eval().',
          },
          { range: at('local'), symbol: 'local 9' },
          { range: [site('local').nameAt.line + 3, 9, 14], symbol: 'local 9', definition: true },
        ],
        'src/thing.ts': [
          { range: [3, 2, 4], symbol: sym('app', 'src/`a.ts`', 'Thing#go().'), definition: true },
        ],
      }),
    );
    const rows = classifyFile({ ...ctx, scip }, b);
    expect(byCallee(rows, 'helper')).toEqual({
      resolution: 'SEMANTIC',
      reason: null,
      target: 'src/a.ts#helper',
      via: 'scip',
    });
    expect(byCallee(rows, 'x.go')).toMatchObject({
      resolution: 'SEMANTIC',
      target: 'src/thing.ts#Thing.go',
    });
    expect(byCallee(rows, 'React.useState')).toMatchObject({ resolution: 'EXTERNAL', via: 'scip' });
    expect(byCallee(rows, 'eval')).toMatchObject({ resolution: 'UNRESOLVED', reason: 'eval' });
    expect(byCallee(rows, 'local')).toMatchObject({ resolution: 'SEMANTIC', via: 'scip-local' });
    // No occurrence → falls back to the syntactic tier.
    expect(byCallee(rows, 'lib.helper')).toMatchObject({ resolution: 'SYNTACTIC' });
  });
});
