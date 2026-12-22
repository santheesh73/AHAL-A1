// E10–E13: a prediction's report and graph, and the user's dismissals of its items (Contract.md §10–§11).
import { randomBytes } from 'node:crypto';

import {
  base32,
  DISMISSAL_UNDO_WINDOW_MS,
  ID_PREFIXES,
  type CreateDismissalRequest,
  type Dismissal,
  type GraphResponse,
  type ImpactSource,
  type PredictionReport,
} from '@ahal/contracts';
import {
  createDismissal,
  dismissalById,
  indexObject,
  predictionGraph,
  predictionHasItem,
  predictionReport,
  pullRequestCommentUrl,
  undoDismissal,
  userDismissals,
  withTenant,
} from '@ahal/db';

import { HttpProblem } from '../../problem.js';
import { authOf, notFound, objectForUser } from './access.js';
import type { DashboardDeps, LiveHandlers } from './types.js';
import { isoSeconds } from './util.js';

/** `dis_` + 10 chars of creation time + 16 random chars (ULID-like: sortable, 26 characters). */
export const newDismissalId = (now: Date): string =>
  ID_PREFIXES.dismissal +
  base32(BigInt(now.getTime()), 10) +
  base32(BigInt(`0x${randomBytes(10).toString('hex')}`), 16);

/**
 * E11's filters over the stored graph. Changed symbols (depth 0) are the graph's roots and always kept; other nodes
 * must be within `depth` and of a requested `source`. `limit` then keeps the highest-ranked nodes (changed first, then
 * risk contribution, then shallower), preserving the stored order; edges to dropped nodes go too.
 */
export function filterGraph(
  g: GraphResponse,
  q: { depth: number; sources: readonly ImpactSource[] | null; limit: number },
): GraphResponse {
  const unfiltered = q.depth >= 6 && q.sources === null;
  const eligible = g.nodes.filter(
    (n) =>
      n.isChanged || (n.depth <= q.depth && (q.sources === null || q.sources.includes(n.source))),
  );
  let kept = eligible;
  if (eligible.length > q.limit) {
    const ranked = [...eligible].sort(
      (a, b) =>
        Number(b.isChanged) - Number(a.isChanged) ||
        b.riskContribution - a.riskContribution ||
        a.depth - b.depth ||
        (a.id < b.id ? -1 : 1),
    );
    const keep = new Set(ranked.slice(0, q.limit).map((n) => n.id));
    kept = eligible.filter((n) => keep.has(n.id));
  }
  const ids = new Set(kept.map((n) => n.id));
  return {
    predictionId: g.predictionId,
    nodes: kept,
    edges: g.edges.filter((e) => ids.has(e.source) && ids.has(e.target)),
    // The stored graph may already be capped at analysis time: its own count stands for the unfiltered request.
    totalNodes: unfiltered ? Math.max(g.totalNodes, eligible.length) : eligible.length,
    truncated: (unfiltered && g.truncated) || kept.length < eligible.length,
  };
}

const toDismissal = (d: {
  id: string;
  predictionId: string;
  itemId: string;
  reason: Dismissal['reason'];
  note: string | null;
  createdAt: Date;
}): Dismissal => ({
  id: d.id,
  predictionId: d.predictionId,
  itemId: d.itemId,
  reason: d.reason,
  note: d.note,
  createdAt: isoSeconds(d.createdAt),
  undoableUntil: isoSeconds(new Date(d.createdAt.getTime() + DISMISSAL_UNDO_WINDOW_MS)),
});

export function predictionHandlers(deps: DashboardDeps): LiveHandlers {
  return {
    E10: async (request) => {
      const ctx = authOf(request);
      const { predictionId } = request.params as { predictionId: string };
      const access = await objectForUser(deps, ctx, predictionId);
      return withTenant(deps.db, access.installationId, async (tx) => {
        const report = await predictionReport(tx, predictionId);
        if (!report) throw notFound();
        const mine = await userDismissals(tx, predictionId, ctx.user.id);
        const commentUrl = await pullRequestCommentUrl(tx, report.prId, access.repo.fullName);
        // The stored report is immutable. The comment is posted after it is saved, and `dismissed` is the caller's own
        // state; the ETag covers both.
        const body: PredictionReport = {
          ...report,
          commentUrl: commentUrl ?? report.commentUrl,
          items: report.items.map((i) => ({ ...i, dismissed: mine.get(i.id) ?? null })),
        };
        return body;
      });
    },

    E11: async (request) => {
      const ctx = authOf(request);
      const { predictionId } = request.params as { predictionId: string };
      const q = request.query as { depth: number; source?: string; limit: number };
      const access = await objectForUser(deps, ctx, predictionId);
      const graph = await withTenant(deps.db, access.installationId, (tx) =>
        predictionGraph(tx, predictionId),
      );
      if (!graph) throw notFound();
      return filterGraph(graph, {
        depth: q.depth,
        sources: q.source ? (q.source.split(',') as ImpactSource[]) : null,
        limit: q.limit,
      });
    },

    E12: async (request, reply) => {
      const ctx = authOf(request);
      const { predictionId, itemId } = request.params as { predictionId: string; itemId: string };
      const body = request.body as CreateDismissalRequest;
      const access = await objectForUser(deps, ctx, predictionId);
      const now = deps.now();
      const createdAt = new Date(Math.floor(now.getTime() / 1000) * 1000);
      const result = await withTenant(deps.db, access.installationId, async (tx) => {
        if (!(await predictionHasItem(tx, predictionId, itemId))) throw notFound();
        const id = newDismissalId(now);
        const r = await createDismissal(tx, {
          id,
          predictionId,
          itemId,
          userId: ctx.user.id,
          reason: body.reason,
          note: body.note ?? null,
          createdAt,
        });
        if (r.created)
          await indexObject(tx, {
            id,
            installationId: access.installationId,
            repoId: access.repo.id,
          });
        return r;
      });
      if (!result.created)
        throw new HttpProblem('conflict', 'You already dismissed this item.', {
          existingDismissalId: result.existingId,
        });
      reply.code(201);
      return toDismissal(result.row);
    },

    E13: async (request, reply) => {
      const ctx = authOf(request);
      const { dismissalId } = request.params as { dismissalId: string };
      const access = await objectForUser(deps, ctx, dismissalId);
      const now = deps.now();
      await withTenant(deps.db, access.installationId, async (tx) => {
        const d = await dismissalById(tx, dismissalId);
        if (!d || d.undoneAt) throw notFound();
        if (d.userId !== ctx.user.id)
          throw new HttpProblem('forbidden', 'Only the user who dismissed an item can undo it.');
        if (now.getTime() - d.createdAt.getTime() > DISMISSAL_UNDO_WINDOW_MS)
          throw new HttpProblem(
            'undo_window_expired',
            'Dismissals can be undone for 24 hours after they are made.',
          );
        await undoDismissal(tx, dismissalId, now);
      });
      return reply.code(204).send();
    },
  };
}
