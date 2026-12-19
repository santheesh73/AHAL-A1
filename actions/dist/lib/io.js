// Minimal GitHub Actions runtime I/O with Node built-ins only (no @actions/*): inputs from INPUT_*, outputs appended to
// $GITHUB_OUTPUT, and workflow commands for notices and warnings.
import { randomUUID } from 'node:crypto';
import { appendFileSync } from 'node:fs';
/** An action input as the runner passes it: `INPUT_<NAME>` with spaces as `_`, upper-cased; trimmed. */
export function getInput(env, name, fallback = '') {
    const v = env[`INPUT_${name.replace(/ /g, '_').toUpperCase()}`];
    const t = v?.trim() ?? '';
    return t === '' ? fallback : t;
}
/** A positive integer input, or the fallback when unset or invalid. */
export function getIntInput(env, name, fallback, max = Number.MAX_SAFE_INTEGER) {
    const n = Number(getInput(env, name));
    return Number.isInteger(n) && n > 0 ? Math.min(n, max) : fallback;
}
/** Writes `name=value` to $GITHUB_OUTPUT (multi-line safe), or to stdout when not on a runner. */
export function setOutput(env, name, value, write = appendFileSync) {
    const file = env.GITHUB_OUTPUT;
    if (!file) {
        process.stdout.write(`${name}=${value}\n`);
        return;
    }
    const delimiter = `ahal_${randomUUID()}`;
    write(file, `${name}<<${delimiter}\n${value}\n${delimiter}\n`);
}
const escapeData = (s) => s.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
export const notice = (message) => process.stdout.write(`::notice::${escapeData(message)}\n`);
export const warning = (message) => process.stdout.write(`::warning::${escapeData(message)}\n`);
export const info = (message) => process.stdout.write(`${message}\n`);
/** Hides a value in the job's log (the OIDC token). */
export const mask = (value) => process.stdout.write(`::add-mask::${escapeData(value)}\n`);
