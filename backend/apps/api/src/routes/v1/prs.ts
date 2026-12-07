// E08–E09: a repository's pull requests and one PR's prediction history (Contract.md §9).
import type { Page, PullRequestDetail, PullRequestSummary, RiskBand } from '@ahal/contracts';
import { listPullRequests, predictionHistory, pullRequestByNumber, withTenant } from '@ahal/db';

import { authOf, notFound, repoForUser } from './access.js';
import type { DashboardDeps, LiveHandlers } from './types.js';
import { decodeCursor, encodeCursor, invalidField } from './util.js';

export function prHandlers(deps: DashboardDeps): LiveHandlers {
  return {
    E08: async (request) => {
      const { repoId } = request.params as { repoId: string };
      const q = request.query as {
        state: 'open' | 'merged' | 'closed' | 'all';
        band?: string;
        status?: string;
        q?: string;
        sort: 'updated' | 'risk';
        cursor?: string;
        limit: number;
      };
      const access = await repoForUser(deps, authOf(request), repoId);
      // The cursor carries the sort key of the last row: `u` (updated time) or `r` (latest score, -1 when none).
      let after: { key: string | number; id: string } | undefined;
      if (q.cursor) {
        const c = decodeCursor(q.cursor);
        const key = q.sort === 'risk' ? c.r : c.u;
        const valid =
          typeof c.i === 'string' &&
          (q.sort === 'risk'
            ? Number.isInteger(key)
            : typeof key === 'string' && !Number.isNaN(Date.parse(key)));
        if (!valid) throw invalidField('cursor', 'Invalid cursor for this sort');
        after = { key: key as string | number, id: c.i as string };
      }
      const { rows, hasMore } = await withTenant(deps.db, access.installationId, (tx) =>
        listPullRequests(
          tx,
          { id: repoId, fullName: access.repo.fullName },
          {
            state: q.state,
            ...(q.band ? { bands: q.band.split(',') as RiskBand[] } : {}),
            ...(q.status ? { statuses: q.status.split(',') } : {}),
            ...(q.q ? { q: q.q } : {}),
            sort: q.sort,
            ...(after ? { after } : {}),
            limit: q.limit,
          },
        ),
      );
      const last = rows.at(-1);
      const page: Page<PullRequestSummary> = {
        data: rows.map((r) => r.summary),
        nextCursor:
          hasMore && last
            ? encodeCursor(
                q.sort === 'risk'
                  ? { r: last.sortKey, i: last.summary.id }
                  : { u: last.sortKey, i: last.summary.id },
              )
            : null,
      };
      return page;
    },

    E09: async (request) => {
      const { repoId, prNumber } = request.params as { repoId: string; prNumber: number };
      const access = await repoForUser(deps, authOf(request), repoId);
      return withTenant(deps.db, access.installationId, async (tx) => {
        const pr = await pullRequestByNumber(
          tx,
          { id: repoId, fullName: access.repo.fullName },
          prNumber,
        );
        if (!pr) throw notFound();
        const body: PullRequestDetail = {
          pullRequest: pr,
          predictions: await predictionHistory(tx, pr.id),
        };
        return body;
      });
    },
  };
}
