import { describe, expect, it } from 'vitest';

import { apiBase } from '../src/lib/api.js';
import { getInput, getIntInput, setOutput } from '../src/lib/io.js';
import { NoOidcError, requestIdToken } from '../src/lib/oidc.js';

describe('action I/O', () => {
  it('reads inputs the way the runner passes them', () => {
    const env = { INPUT_API_URL: ' https://x ', 'INPUT_WAIT-SECONDS': '30', INPUT_EMPTY: '' };
    expect(getInput(env, 'api_url')).toBe('https://x');
    expect(getInput(env, 'empty', 'd')).toBe('d');
    expect(getIntInput(env, 'wait-seconds', 300)).toBe(30);
    expect(getIntInput({ 'INPUT_WAIT-SECONDS': '-1' }, 'wait-seconds', 300)).toBe(300);
    expect(getIntInput({ 'INPUT_WAIT-SECONDS': '9999' }, 'wait-seconds', 300, 3600)).toBe(3600);
  });

  it('writes multi-line-safe outputs', () => {
    const writes: string[] = [];
    setOutput({ GITHUB_OUTPUT: '/out' }, 'files', 'a b\nc', (_f, d) => writes.push(String(d)));
    expect(writes[0]).toMatch(/^files<<(ahal_[0-9a-f-]+)\na b\nc\n\1\n$/);
  });

  it('accepts https API URLs, and http only for localhost', () => {
    expect(apiBase('https://ahal.example.com/')).toBe('https://ahal.example.com');
    expect(apiBase('http://127.0.0.1:4000')).toBe('http://127.0.0.1:4000');
    expect(() => apiBase('http://ahal.example.com')).toThrow(/https/);
  });

  it('requests the OIDC token with the audience, and explains when there is none', async () => {
    await expect(requestIdToken({}, 'ahal')).rejects.toBeInstanceOf(NoOidcError);
    let asked = '';
    const token = await requestIdToken(
      {
        ACTIONS_ID_TOKEN_REQUEST_URL: 'https://t.example/token?x=1',
        ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'rt',
      },
      'ahal',
      ((url: URL, init: RequestInit) => {
        asked = `${url.toString()} ${(init.headers as Record<string, string>).authorization}`;
        return Promise.resolve(new Response(JSON.stringify({ value: 'jwt' })));
      }) as unknown as typeof fetch,
    );
    expect(token).toBe('jwt');
    expect(asked).toBe('https://t.example/token?x=1&audience=ahal Bearer rt');
  });
});
