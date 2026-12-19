import { describe, expect, it } from 'vitest';

import { selectTests } from '../src/select-tests/main.js';

const SHA = 'a'.repeat(40);
const env = {
  'INPUT_API-URL': 'https://ahal.example.com',
  'INPUT_WAIT-SECONDS': '30',
  'INPUT_POLL-SECONDS': '10',
  GITHUB_EVENT_PATH: '/event.json',
  ACTIONS_ID_TOKEN_REQUEST_URL: 'https://t.example/token',
  ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'rt',
};
const event = JSON.stringify({ pull_request: { number: 7, head: { sha: SHA } } });

/** A fake fetch: the token endpoint, then S06 answers in order. */
function fakeFetch(answers: { status: number; body?: unknown }[]) {
  const urls: string[] = [];
  const f = (url: URL | string) => {
    const u = url.toString();
    urls.push(u);
    if (u.startsWith('https://t.example'))
      return Promise.resolve(new Response(JSON.stringify({ value: 'jwt' })));
    const a = answers.shift() ?? { status: 500 };
    return Promise.resolve(new Response(JSON.stringify(a.body ?? {}), { status: a.status }));
  };
  return { fetch: f as unknown as typeof fetch, urls };
}

const run = (fetchImpl: typeof fetch, over: Record<string, string | undefined> = {}) => {
  let t = 0;
  return selectTests({
    env: { ...env, ...over },
    fetch: fetchImpl,
    readEvent: () => Promise.resolve(event),
    sleep: (ms) => {
      t += ms;
      return Promise.resolve();
    },
    now: () => t,
  });
};

const pending = {
  status: 200,
  body: { mode: 'pending', reason: 'analysis running', runner: null, command: null, files: [] },
};

describe('select-tests', () => {
  it('passes the selection through, after waiting while pending', async () => {
    const f = fakeFetch([
      pending,
      {
        status: 200,
        body: {
          mode: 'selected',
          reason: 'enforced: 1 of 9 test files',
          runner: 'vitest',
          command: 'npx vitest run a.test.ts',
          files: ['a.test.ts'],
        },
      },
    ]);
    expect(await run(f.fetch)).toEqual({
      mode: 'selected',
      reason: 'enforced: 1 of 9 test files',
      files: ['a.test.ts'],
      command: 'npx vitest run a.test.ts',
      runner: 'vitest',
    });
    expect(f.urls[1]).toBe(`https://ahal.example.com/actions/selected-tests?pr=7&sha=${SHA}`);
    // A fresh OIDC token before each poll: token, S06 (pending), token, S06.
    expect(f.urls.filter((u) => u.startsWith('https://t.example'))).toHaveLength(2);
  });

  it('falls back to all on every other path, never throwing', async () => {
    const cases: [ReturnType<typeof fakeFetch>, Record<string, string | undefined>, RegExp][] = [
      [
        fakeFetch([
          {
            status: 200,
            body: {
              mode: 'all',
              reason: 'gate not met: x',
              runner: null,
              command: null,
              files: [],
            },
          },
        ]),
        {},
        /gate not met/,
      ],
      [fakeFetch([pending, pending, pending, pending]), {}, /still pending after 30 s/],
      [fakeFetch([{ status: 404 }]), {}, /answered 404/],
      [fakeFetch([{ status: 200, body: { nope: 1 } }]), {}, /unexpected/],
      [
        fakeFetch([
          {
            status: 200,
            body: { mode: 'selected', reason: 'x', runner: 'vitest', command: null, files: [] },
          },
        ]),
        {},
        /no runnable/,
      ],
      [fakeFetch([]), { ACTIONS_ID_TOKEN_REQUEST_URL: undefined }, /no OIDC token/],
      [fakeFetch([]), { GITHUB_EVENT_PATH: undefined }, /GITHUB_EVENT_PATH/],
      [fakeFetch([]), { 'INPUT_API-URL': 'http://ahal.example.com' }, /https/],
    ];
    for (const [f, over, reason] of cases) {
      const s = await run(f.fetch, over);
      expect(s.mode).toBe('all');
      expect(s.files).toEqual([]);
      expect(s.reason).toMatch(reason);
    }
    const network = (() => Promise.reject(new Error('ECONNREFUSED'))) as unknown as typeof fetch;
    expect(await run(network)).toMatchObject({ mode: 'all', reason: 'ECONNREFUSED' });
  });

  it('is not a pull request event without one', async () => {
    const s = await selectTests({ env, readEvent: () => Promise.resolve('{}') });
    expect(s).toMatchObject({ mode: 'all', reason: 'not a pull_request event' });
  });
});
