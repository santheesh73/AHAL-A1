// Real process execution and file system for the T1 runner. Output is capped; a timeout kills the whole process group.
import { spawn } from 'node:child_process';
import { access, readFile, writeFile } from 'node:fs/promises';

import type { Exec, RunnerFs } from './runner.js';

const MAX_OUTPUT = 1 << 20;

/**
 * The only variables of the caller's environment that reach third-party installs and test suites: what a package
 * manager needs to find tools, the registry and the network. Credentials such as DATABASE_URL or GITHUB_TOKEN are
 * never passed on.
 */
const PASSED_ENV =
  /^(PATH|HOME|USER|LOGNAME|SHELL|TMPDIR|TEMP|TMP|LANG|LC_[A-Z]+|TERM|TZ|CI|COREPACK_[A-Z_]+|npm_config_[a-z_]+|NPM_CONFIG_[A-Z_]+|YARN_[A-Z_]+|PNPM_HOME|HTTPS?_PROXY|https?_proxy|NO_PROXY|no_proxy|NODE_EXTRA_CA_CERTS|SSL_CERT_FILE|SSL_CERT_DIR)$/;

/** The child environment: the allowlisted part of `parent`, then the step's own variables. */
export function childEnv(
  parent: NodeJS.ProcessEnv,
  step: Record<string, string> = {},
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(parent))
    if (v !== undefined && PASSED_ENV.test(k)) env[k] = v;
  return { ...env, ...step };
}

// Children run in their own process group (so a timeout kills Stryker's workers too), which also means a Ctrl-C
// on the CLI does not reach them: forward SIGINT / SIGTERM to every live group, then exit.
const live = new Set<number>();
let forwarding = false;
function forwardSignals(): void {
  if (forwarding) return;
  forwarding = true;
  for (const sig of ['SIGINT', 'SIGTERM'] as const)
    process.once(sig, () => {
      for (const pid of live)
        try {
          process.kill(-pid, 'SIGKILL');
        } catch {
          // already gone
        }
      process.exit(sig === 'SIGINT' ? 130 : 143);
    });
}

export const nodeExec: Exec = (cmd, args, { cwd, timeoutMs, env }) =>
  new Promise((resolve) => {
    const child = spawn(cmd, [...args], {
      cwd,
      env: childEnv(process.env, env),
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true,
    });
    forwardSignals();
    if (child.pid !== undefined) live.add(child.pid);
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    child.stdout.on('data', (d: Buffer) => {
      if (stdout.length < MAX_OUTPUT) stdout += d.toString('utf8');
    });
    child.stderr.on('data', (d: Buffer) => {
      if (stderr.length < MAX_OUTPUT) stderr += d.toString('utf8');
    });
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        if (child.pid !== undefined) process.kill(-child.pid, 'SIGKILL');
      } catch {
        child.kill('SIGKILL');
      }
    }, timeoutMs);
    child.on('error', (e) => {
      clearTimeout(timer);
      if (child.pid !== undefined) live.delete(child.pid);
      resolve({ code: null, stdout, stderr: `${stderr}${e.message}`, timedOut });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (child.pid !== undefined) live.delete(child.pid);
      resolve({ code, stdout, stderr, timedOut });
    });
  });

export const nodeFs: RunnerFs = {
  exists: (path) =>
    access(path).then(
      () => true,
      () => false,
    ),
  readFile: (path) => readFile(path, 'utf8'),
  writeFile: (path, data) => writeFile(path, data),
};
