// Per-job temporary directories, always cleaned up (plan §3: one ephemeral working directory per job).
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export interface JobDir {
  path: string;
  cleanup(): Promise<void>;
}

export async function createJobDir(prefix = 'ahal-job-', root = tmpdir()): Promise<JobDir> {
  const path = await mkdtemp(join(root, prefix));
  let removed = false;
  return {
    path,
    cleanup: async () => {
      if (removed) return;
      removed = true;
      await rm(path, { recursive: true, force: true });
    },
  };
}

/** Runs `fn` in a fresh job directory and removes it afterwards, even when `fn` throws. */
export async function withJobDir<T>(
  fn: (dir: string) => Promise<T>,
  prefix?: string,
  root?: string,
): Promise<T> {
  const dir = await createJobDir(prefix, root);
  try {
    return await fn(dir.path);
  } finally {
    await dir.cleanup();
  }
}
