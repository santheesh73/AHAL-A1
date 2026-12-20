// coverage-recorder: run each test file alone with coverage, reduce to executed line ranges, gzip and upload to AHAL
// (S05) with the job's OIDC token. Advisory: every failure is a warning, the step always succeeds.
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import { gzipSync } from 'node:zlib';
import { apiBase } from '../lib/api.js';
import { getInput, getIntInput, info, mask, notice, setOutput, warning, } from '../lib/io.js';
import { requestIdToken } from '../lib/oidc.js';
import { reduceCoverage } from './istanbul.js';
import { coverageArgs, defaultCommand, detectRunner, isTestFile, runOnce, splitCommand, } from './runner.js';
const exec = promisify(execFile);
/** Contract caps (S05): stop collecting before them. */
const MAX_ENTRIES = 200_000;
const MAX_BYTES = 10 * 1024 * 1024;
async function gitOut(cwd, args) {
    const { stdout } = await exec('git', args, { cwd, maxBuffer: 256 * 1024 * 1024 });
    return stdout;
}
const gitLines = async (cwd, args) => (await gitOut(cwd, args)).split('\n').filter(Boolean);
export async function recordCoverage(deps) {
    const env = deps.env;
    const now = deps.now ?? Date.now;
    const started = now();
    const empty = { testFiles: 0, failedFiles: 0, entries: 0 };
    try {
        const api = apiBase(getInput(env, 'api-url'));
        if (!env.ACTIONS_ID_TOKEN_REQUEST_URL || !env.ACTIONS_ID_TOKEN_REQUEST_TOKEN)
            return {
                status: 'skipped',
                ...empty,
                reason: 'no OIDC token available (the job needs permissions: id-token: write)',
            };
        const cwd = resolve(env.GITHUB_WORKSPACE ?? process.cwd(), getInput(env, 'working-directory', '.'));
        const root = (await gitLines(cwd, ['rev-parse', '--show-toplevel']))[0];
        const sha = env.GITHUB_SHA ?? (await gitLines(cwd, ['rev-parse', 'HEAD']))[0];
        const pkg = JSON.parse(await readFile(join(cwd, 'package.json'), 'utf8').catch(() => '{}'));
        const runnerInput = getInput(env, 'runner', 'auto');
        const runner = runnerInput === 'vitest' || runnerInput === 'jest' ? runnerInput : detectRunner(pkg);
        if (!runner)
            return {
                status: 'skipped',
                ...empty,
                reason: 'no Vitest or Jest in package.json (set the runner input)',
            };
        const command = splitCommand(getInput(env, 'command', defaultCommand(runner)));
        const maxFiles = getIntInput(env, 'max-files', 500, 10_000);
        const fileTimeoutMs = getIntInput(env, 'file-timeout-seconds', 300) * 1000;
        const budgetMs = getIntInput(env, 'timeout-minutes', 60) * 60_000;
        // Test files under the working directory, as repo-relative paths (what AHAL's graph names them).
        const prefix = relative(root, cwd).split(sep).join('/');
        const listed = (await gitOut(cwd, ['ls-files', '-z', '--full-name']))
            .split('\0')
            .filter((f) => f && isTestFile(f))
            .sort();
        const tests = listed.slice(0, maxFiles);
        if (listed.length > maxFiles)
            warning(`AHAL: ${listed.length} test files; recording the first ${maxFiles} (max-files)`);
        const outDir = await mkdtemp(join(tmpdir(), 'ahal-coverage-'));
        const entries = [];
        let failed = 0;
        let ran = 0;
        let timedOut = false;
        // Test processes get no way to mint this job's OIDC token.
        const testEnv = { ...process.env, CI: 'true' };
        delete testEnv.ACTIONS_ID_TOKEN_REQUEST_URL;
        delete testEnv.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
        try {
            for (const test of tests) {
                if (now() - started > budgetMs) {
                    warning(`AHAL: timeout-minutes reached after ${ran} of ${tests.length} test files`);
                    timedOut = true;
                    break;
                }
                const local = prefix ? test.slice(prefix.length + 1) : test;
                const dir = join(outDir, String(ran));
                ran++;
                const r = await runOnce(coverageArgs(runner, command, local, dir), {
                    cwd,
                    timeoutMs: fileTimeoutMs,
                    env: testEnv,
                });
                if (!r.ok) {
                    failed++;
                    info(`AHAL: ${test} skipped (${r.reason})`);
                    continue;
                }
                const json = JSON.parse(await readFile(join(dir, 'coverage-final.json'), 'utf8').catch(() => '{}'));
                entries.push(...reduceCoverage(json, root, test));
                await rm(dir, { recursive: true, force: true });
                if (entries.length >= MAX_ENTRIES) {
                    warning(`AHAL: ${MAX_ENTRIES} coverage entries reached; the rest is not recorded`);
                    entries.length = MAX_ENTRIES;
                    break;
                }
            }
        }
        finally {
            await rm(outDir, { recursive: true, force: true });
        }
        // AHAL uses the upload nearest each PR's base, so a broken or cut-short night must not replace a good one.
        const counts = { testFiles: ran, failedFiles: failed, entries: entries.length };
        if (entries.length === 0)
            return { status: 'skipped', ...counts, reason: 'no coverage recorded; nothing uploaded' };
        if (timedOut || failed * 2 > ran)
            return {
                status: 'skipped',
                ...counts,
                reason: timedOut
                    ? 'timeout-minutes reached; incomplete coverage not uploaded'
                    : `${failed} of ${ran} test files failed; incomplete coverage not uploaded`,
            };
        const body = { v: 1, sha, runner, entries };
        const raw = Buffer.from(JSON.stringify(body));
        if (raw.length > MAX_BYTES)
            return {
                status: 'failed',
                testFiles: ran,
                failedFiles: failed,
                entries: entries.length,
                reason: 'coverage over 10 MB; lower max-files',
            };
        const token = await requestIdToken(env, getInput(env, 'audience', 'ahal'), deps.fetch);
        mask(token);
        const res = await (deps.fetch ?? fetch)(`${api}/actions/coverage`, {
            method: 'POST',
            headers: {
                authorization: `Bearer ${token}`,
                'content-type': 'application/json',
                'content-encoding': 'gzip',
            },
            body: gzipSync(raw),
            signal: AbortSignal.timeout(120_000),
        });
        if (res.status !== 202) {
            const detail = await res
                .json()
                .then((p) => p?.detail ?? '')
                .catch(() => '');
            return {
                status: 'failed',
                testFiles: ran,
                failedFiles: failed,
                entries: entries.length,
                reason: `upload refused (${res.status}) ${detail}`.trim(),
            };
        }
        const accepted = (await res.json());
        return {
            status: 'uploaded',
            testFiles: ran,
            failedFiles: failed,
            entries: accepted.entries,
            uploadId: accepted.uploadId,
        };
    }
    catch (e) {
        return { status: 'failed', ...empty, reason: e instanceof Error ? e.message : String(e) };
    }
}
export async function main(env = process.env) {
    const r = await recordCoverage({ env });
    setOutput(env, 'status', r.status);
    setOutput(env, 'entries', String(r.entries));
    setOutput(env, 'upload-id', r.uploadId ?? '');
    const summary = `${r.testFiles} test files, ${r.failedFiles} skipped, ${r.entries} coverage entries`;
    if (r.status === 'uploaded')
        notice(`AHAL: coverage uploaded (${summary})`);
    else
        warning(`AHAL: coverage not uploaded: ${r.reason ?? 'unknown'} (${summary}). This step never fails the build.`);
}
