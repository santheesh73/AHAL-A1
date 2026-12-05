import { describe, expect, it } from 'vitest';

import {
  createModuleResolver,
  parseFiles,
  type FragmentOptions,
  type GraphFragment,
  type SourceFile,
} from '../src/index.js';
import { getParser } from './helpers.js';

async function fragmentOf(
  files: Record<string, string>,
  extra: Partial<FragmentOptions> = {},
): Promise<GraphFragment> {
  const list: SourceFile[] = Object.entries(files).map(([path, text]) => ({ path, text }));
  const modules = createModuleResolver({ files: list.map((f) => f.path) });
  return parseFiles(list, await getParser(), { modules, ...extra });
}

const edgeTuples = (f: GraphFragment) =>
  f.edges.map((e) => `${e.src} -${e.kind}/${e.resolution}-> ${e.dst ?? `null(${e.reason})`}`);
const kindOf = (f: GraphFragment, id: string) => f.symbols.find((s) => s.id === id)?.kind;

describe('parseFiles', () => {
  it('emits symbols with 1-based line ranges, a file node per file and sorted output', async () => {
    const f = await fragmentOf({
      'src/a.ts': 'export function a() {\n  return 1;\n}\nfunction hidden() {}\n',
    });
    expect(f.symbols.map((s) => [s.id, s.kind, s.lineStart, s.lineEnd, s.isExported])).toEqual([
      ['src/a.ts', 'file', 1, 5, false],
      ['src/a.ts#a', 'function', 1, 3, true],
      ['src/a.ts#hidden', 'function', 4, 4, false],
    ]);
    expect([...f.symbols.map((s) => s.id)]).toEqual([...f.symbols.map((s) => s.id)].sort());
  });

  it('links calls through barrels, default exports and path aliases (re-exports are transparent)', async () => {
    const modules = createModuleResolver({
      files: ['src/lib/impl.ts', 'src/lib/index.ts', 'src/app.ts', 'src/def.ts'],
      aliases: [{ pattern: '@lib/*', targets: ['src/lib/*'] }],
    });
    const files: SourceFile[] = [
      { path: 'src/lib/impl.ts', text: 'export function work() {}\n' },
      { path: 'src/lib/index.ts', text: "export * from './impl';\n" },
      { path: 'src/def.ts', text: 'export default function run() {}\n' },
      {
        path: 'src/app.ts',
        text: "import { work } from '@lib/index';\nimport run from './def';\nexport function main() {\n  work();\n  run();\n}\n",
      },
    ];
    const f = parseFiles(files, await getParser(), { modules });
    expect(edgeTuples(f)).toContain('src/app.ts#main -call/SYNTACTIC-> src/lib/impl.ts#work');
    expect(edgeTuples(f)).toContain('src/app.ts#main -call/SYNTACTIC-> src/def.ts#run');
    expect(edgeTuples(f)).toContain('src/app.ts -import/SYNTACTIC-> src/lib/impl.ts#work');
  });

  it('keeps UNRESOLVED edges with a reason and drops EXTERNAL ones', async () => {
    const f = await fragmentOf({
      'src/x.ts':
        "import { map } from 'lodash';\nexport async function go(k: string, t: any) {\n  map([1], (x) => x);\n  const m = await import('./' + k);\n  t[k]();\n  console.log(1);\n}\n",
    });
    const t = edgeTuples(f);
    expect(t.some((e) => e.includes('lodash'))).toBe(false);
    expect(t.filter((e) => e.includes('null(')).sort()).toEqual([
      'src/x.ts#go -call/UNRESOLVED-> null(computed_call)',
      'src/x.ts#go -import/UNRESOLVED-> null(dynamic_import)',
    ]);
  });

  it('resolves constructor-injected members through the declared type and interface dispatch', async () => {
    const f = await fragmentOf({
      'src/repo.ts': 'export interface Repo {\n  find(id: string): string;\n}\n',
      'src/sql.ts':
        "import type { Repo } from './repo';\nexport class SqlRepo implements Repo {\n  find(id: string) {\n    return id;\n  }\n}\n",
      'src/svc.ts':
        "import type { Repo } from './repo';\nexport class Service {\n  constructor(private repo: Repo) {}\n  get(id: string) {\n    return this.repo.find(id);\n  }\n}\n",
    });
    const t = edgeTuples(f);
    expect(t).toContain('src/svc.ts#Service.get -call/SYNTACTIC-> src/repo.ts#Repo.find');
    expect(t).toContain('src/repo.ts#Repo.find -call/SYNTACTIC-> src/sql.ts#SqlRepo.find');
    // One-way: an override does not depend on its base member (siblings must not affect each other).
    expect(t).not.toContain('src/sql.ts#SqlRepo.find -call/SYNTACTIC-> src/repo.ts#Repo.find');
    expect(t).toContain('src/sql.ts#SqlRepo -call/SYNTACTIC-> src/repo.ts#Repo');
  });

  it('does not resolve a deeper member chain against its root', async () => {
    const f = await fragmentOf({
      'src/a.ts': 'export class A {\n  b: unknown;\n  m() {}\n  run() {\n    this.b.m();\n  }\n}\n',
    });
    expect(edgeTuples(f)).toContain('src/a.ts#A.run -call/UNRESOLVED-> null(untyped_any)');
    expect(edgeTuples(f).some((e) => e.endsWith('-> src/a.ts#A.m'))).toBe(false);
  });

  it('emits render edges and classifies components, jobs and tests', async () => {
    const f = await fragmentOf({
      'src/Button.tsx': 'export function Button() {\n  return <b />;\n}\n',
      'src/Page.tsx':
        "import { Button } from './Button';\nexport const Page = () => <Button />;\nexport function helper() {}\n",
      'src/jobs/email.ts': 'export function sendEmail() {}\nexport function toString2() {}\n',
      'src/work.ts': 'export class ImageWorker {}\n',
      'src/a.test.ts': 'export function t() {}\n',
    });
    expect(kindOf(f, 'src/Button.tsx#Button')).toBe('component');
    expect(kindOf(f, 'src/Page.tsx#Page')).toBe('component');
    expect(kindOf(f, 'src/Page.tsx#helper')).toBe('function');
    expect(kindOf(f, 'src/jobs/email.ts#sendEmail')).toBe('job');
    expect(kindOf(f, 'src/work.ts#ImageWorker')).toBe('job');
    expect(f.symbols.find((s) => s.id === 'src/a.test.ts#t')?.isTest).toBe(true);
    expect(f.symbols.find((s) => s.id === 'src/work.ts#ImageWorker')?.isTest).toBe(false);
    expect(edgeTuples(f)).toContain('src/Page.tsx#Page -render/SYNTACTIC-> src/Button.tsx#Button');
  });

  it('honours job and test configuration', async () => {
    const f = await fragmentOf(
      {
        'src/tasks/x.ts': 'export function cleanup() {}\n',
        'src/spec_a.ts': 'export function s() {}\n',
      },
      {
        config: {
          jobPathPatterns: ['^src/tasks/'],
          jobNamePatterns: [],
          testPathPatterns: ['spec_'],
        },
      },
    );
    expect(kindOf(f, 'src/tasks/x.ts#cleanup')).toBe('job');
    expect(f.symbols.find((s) => s.id === 'src/spec_a.ts#s')?.isTest).toBe(true);
  });

  it('rejects invalid configuration patterns', async () => {
    await expect(
      fragmentOf({ 'a.ts': '' }, { config: { jobPathPatterns: ['('] } }),
    ).rejects.toThrow(/invalid job path pattern/);
  });

  it('models Express, Fastify and Next routes with handler edges', async () => {
    const f = await fragmentOf({
      'src/ctl.ts': 'export function list() {}\nexport function make() {}\n',
      'src/server.ts':
        "import { list, make } from './ctl';\nconst app: any = {};\napp.get('/users/:id', list);\napp.post('/users', (req: any) => {\n  make();\n});\napp.route({ method: 'GET', url: '/x', handler: list });\n",
      'app/api/items/route.ts': 'export async function GET() {\n  return 1;\n}\n',
      'pages/api/ping.ts': 'export default function handler() {}\n',
    });
    const routes = f.symbols.filter((s) => s.kind === 'route').map((s) => s.id);
    expect(routes).toEqual([
      'app/api/items/route.ts#route(GET /api/items)',
      'pages/api/ping.ts#route(ANY /api/ping)',
      'src/server.ts#route(GET /users/{id})',
      'src/server.ts#route(GET /x)',
      'src/server.ts#route(POST /users)',
    ]);
    const t = edgeTuples(f);
    expect(t).toContain('src/server.ts#route(GET /users/{id}) -route/SYNTACTIC-> src/ctl.ts#list');
    expect(t).toContain('src/server.ts#route(GET /x) -route/SYNTACTIC-> src/ctl.ts#list');
    // A call inside an inline handler belongs to the route.
    expect(t).toContain('src/server.ts#route(POST /users) -call/SYNTACTIC-> src/ctl.ts#make');
    expect(t).toContain(
      'app/api/items/route.ts#route(GET /api/items) -route/SYNTACTIC-> app/api/items/route.ts#GET',
    );
    expect(t).toContain(
      'pages/api/ping.ts#route(ANY /api/ping) -route/SYNTACTIC-> pages/api/ping.ts#handler',
    );
  });

  it('only emits requested files but resolves against all of them', async () => {
    const files = {
      'a.ts': 'export function a() {}\n',
      'b.ts': "import { a } from './a';\nexport function b() {\n  a();\n}\n",
    };
    const f = await fragmentOf(files, { emit: new Set(['b.ts']) });
    expect(f.symbols.map((s) => s.id)).toEqual(['b.ts', 'b.ts#b']);
    expect(edgeTuples(f)).toContain('b.ts#b -call/SYNTACTIC-> a.ts#a');
  });

  it('is deterministic regardless of input order', async () => {
    const files = {
      'a.ts': 'export function a() {}\n',
      'b.ts': "import { a } from './a';\nexport function b() {\n  a();\n}\n",
    };
    const reversed = Object.fromEntries(Object.entries(files).reverse());
    expect(JSON.stringify(await fragmentOf(reversed))).toBe(
      JSON.stringify(await fragmentOf(files)),
    );
  });

  it('keeps only the file node for files over the size budget', () => {
    const list: SourceFile[] = [{ path: 'big.ts', text: 'export function f() {}\n' }];
    const parser = { parse: () => null };
    const f = parseFiles(list, parser, { modules: createModuleResolver({ files: ['big.ts'] }) });
    expect(f.symbols.map((s) => s.id)).toEqual(['big.ts']);
  });
});
