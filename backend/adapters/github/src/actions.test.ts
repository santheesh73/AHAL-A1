import { describe, expect, it } from 'vitest';

import { createActionsSource } from './actions.js';
import { GitHubApiError } from './issues.js';

const R = { installationId: 7, owner: 'o', repo: 'r' };

describe('Actions source', () => {
  it('reads a run, paginates its jobs and artifacts, and downloads an artifact', async () => {
    const paths: string[] = [];
    const jobs = Array.from({ length: 150 }, (_, i) => ({
      id: i + 1,
      name: `job ${i}`,
      conclusion: i === 3 ? 'failure' : 'success',
      started_at: '2026-12-01T10:00:00Z',
      completed_at: '2026-12-01T10:01:00Z',
    }));
    const source = createActionsSource({
      request: <T>(_id: number, _m: string, path: string) => {
        paths.push(path);
        if (path === '/repos/o/r/actions/runs/9')
          return Promise.resolve({
            id: 9,
            name: 'CI',
            head_sha: 'a'.repeat(40),
            head_branch: 'main',
            event: 'push',
            run_attempt: 2,
            status: 'completed',
            conclusion: 'failure',
            run_started_at: '2026-12-01T10:00:00Z',
            updated_at: '2026-12-01T10:05:00Z',
            pull_requests: [{ number: 5 }, { number: 3 }],
          } as T);
        const page = Number(/[?&]page=(\d+)/.exec(path)![1]);
        if (path.includes('/jobs'))
          return Promise.resolve({
            total_count: 150,
            jobs: jobs.slice((page - 1) * 100, page * 100),
          } as T);
        return Promise.resolve({
          total_count: 1,
          artifacts: [{ id: 4, name: 'junit', size_in_bytes: 10, expired: false }],
        } as T);
      },
      download: (_id, path) => Promise.resolve({ status: 'ok', bytes: Buffer.from(path) }),
    });
    expect(await source.workflowRun(R, 9)).toEqual({
      id: 9,
      name: 'CI',
      headSha: 'a'.repeat(40),
      headBranch: 'main',
      event: 'push',
      attempt: 2,
      status: 'completed',
      conclusion: 'failure',
      startedAt: '2026-12-01T10:00:00Z',
      completedAt: '2026-12-01T10:05:00Z',
      prNumbers: [3, 5],
    });
    const js = await source.runJobs(R, 9, 2);
    expect(js).toHaveLength(150);
    expect(js[3]).toMatchObject({ id: 4, conclusion: 'failure' });
    expect(await source.runArtifacts(R, 9)).toEqual([
      { id: 4, name: 'junit', sizeInBytes: 10, expired: false },
    ]);
    expect(await source.downloadArtifact(R, 4, { maxBytes: 1, timeoutMs: 1 })).toEqual({
      status: 'ok',
      bytes: Buffer.from('/repos/o/r/actions/artifacts/4/zip'),
    });
    expect(paths).toEqual([
      '/repos/o/r/actions/runs/9',
      '/repos/o/r/actions/runs/9/attempts/2/jobs?per_page=100&page=1',
      '/repos/o/r/actions/runs/9/attempts/2/jobs?per_page=100&page=2',
      '/repos/o/r/actions/runs/9/artifacts?per_page=100&page=1',
    ]);
  });

  it('returns null for a run GitHub no longer has, and rethrows other errors', async () => {
    const failing = (status: number) =>
      createActionsSource({
        request: () => Promise.reject(new GitHubApiError('x', status, null)),
        download: () => Promise.reject(new Error('unused')),
      });
    expect(await failing(404).workflowRun(R, 1)).toBeNull();
    await expect(failing(500).workflowRun(R, 1)).rejects.toThrow('x');
  });
});
