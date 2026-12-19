// select-tests: ask AHAL (S06) which tests this PR head needs. Outputs `mode` (selected | all), `files`, `command`
// and `reason`. It never fails the build: no OIDC (fork PRs), an error, a timeout or `all` all give mode=all.
import { readFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';

import type { SelectedTestsResponse } from '@ahal/contracts';

import { apiBase } from '../lib/api.js';
import { getInput, getIntInput, mask, notice, setOutput, type Env } from '../lib/io.js';
import { requestIdToken } from '../lib/oidc.js';

export interface SelectDeps {
  env: Env;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<unknown>;
  now?: () => number;
  readEvent?: (path: string) => Promise<string>;
}

export interface Selection {
  mode: 'selected' | 'all';
  reason: string;
  files: string[];
  command: string;
  runner: string;
}

const all = (reason: string): Selection => ({
  mode: 'all',
  reason,
  files: [],
  command: '',
  runner: '',
});

function isResponse(v: unknown): v is SelectedTestsResponse {
  const r = v as Partial<SelectedTestsResponse> | null;
  return (
    !!r &&
    (r.mode === 'selected' || r.mode === 'all' || r.mode === 'pending') &&
    typeof r.reason === 'string' &&
    Array.isArray(r.files) &&
    r.files.every((f: unknown) => typeof f === 'string')
  );
}

export async function selectTests(deps: SelectDeps): Promise<Selection> {
  const env = deps.env;
  const doFetch = deps.fetch ?? fetch;
  const wait = deps.sleep ?? sleep;
  const now = deps.now ?? Date.now;
  try {
    const api = apiBase(getInput(env, 'api-url'));
    const waitMs = getIntInput(env, 'wait-seconds', 300, 3600) * 1000;
    const pollMs = getIntInput(env, 'poll-seconds', 10, 300) * 1000;
    const eventPath = env.GITHUB_EVENT_PATH;
    if (!eventPath) return all('not running in GitHub Actions (no GITHUB_EVENT_PATH)');
    const event = JSON.parse(await (deps.readEvent ?? ((p) => readFile(p, 'utf8')))(eventPath)) as {
      pull_request?: { number?: number; head?: { sha?: string } };
    };
    const pr = event.pull_request?.number;
    const sha = event.pull_request?.head?.sha;
    if (!pr || !sha) return all('not a pull_request event');

    const audience = getInput(env, 'audience', 'ahal');
    const url = `${api}/actions/selected-tests?pr=${pr}&sha=${encodeURIComponent(sha)}`;
    const started = now();
    for (;;) {
      // A fresh token per poll: GitHub's tokens live minutes, and wait-seconds may be up to an hour.
      const token = await requestIdToken(env, audience, doFetch);
      mask(token);
      const res = await doFetch(url, {
        headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
        signal: AbortSignal.timeout(30_000),
      });
      if (res.status !== 200) return all(`AHAL answered ${res.status}`);
      const body: unknown = await res.json();
      if (!isResponse(body)) return all('unexpected answer from AHAL');
      if (body.mode === 'selected')
        return body.files.length && body.command
          ? {
              mode: 'selected',
              reason: body.reason,
              files: body.files,
              command: body.command,
              runner: body.runner ?? '',
            }
          : all('AHAL selected no runnable tests');
      if (body.mode === 'all') return all(body.reason);
      if (now() - started + pollMs > waitMs)
        return all(`still pending after ${Math.round(waitMs / 1000)} s (${body.reason})`);
      await wait(pollMs);
    }
  } catch (e) {
    return all(e instanceof Error ? e.message : String(e));
  }
}

export async function main(env: Env = process.env): Promise<void> {
  const s = await selectTests({ env });
  setOutput(env, 'mode', s.mode);
  setOutput(env, 'reason', s.reason);
  setOutput(env, 'files', s.files.join(' '));
  setOutput(env, 'files-json', JSON.stringify(s.files));
  setOutput(env, 'command', s.command);
  setOutput(env, 'runner', s.runner);
  notice(
    s.mode === 'selected'
      ? `AHAL: run ${s.files.length} selected test files (${s.reason})`
      : `AHAL: run the full test suite (${s.reason})`,
  );
}
