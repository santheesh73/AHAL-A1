import { z } from 'zod';

import {
  GraphNodeIdSchema,
  GraphQuerySchema,
  ListPullRequestsQuerySchema,
  ListReposQuerySchema,
  LoginQuerySchema,
  OverviewQuerySchema,
  PrStateSchema,
} from '@ahal/contracts';

/**
 * URL search schemas, built from the contract's query schemas. Bad values fall back to defaults
 * (`.catch`) so a hand-edited URL never crashes a page.
 */

export const loginSearch = z.object({
  returnTo: LoginQuerySchema.shape.returnTo.catch('/repos'),
  error: z.string().max(100).optional().catch(undefined),
});

export const reposSearch = z.object({
  q: ListReposQuerySchema.shape.q.catch(undefined),
  installationId: ListReposQuerySchema.shape.installationId.catch(undefined),
});

export const overviewSearch = z.object({
  window: OverviewQuerySchema.shape.window.catch('30d'),
});

const prs = ListPullRequestsQuerySchema.shape;
/** E08 `state` filter values in contract order: the PR states, then `all`. */
export const PR_STATE_FILTER_OPTIONS = [...PrStateSchema.options, 'all'] as const satisfies readonly z.output<
  typeof prs.state
>[];
export const prsSearch = z.object({
  state: prs.state.catch('open'),
  band: prs.band.catch(undefined),
  status: prs.status.catch(undefined),
  q: prs.q.catch(undefined),
  sort: prs.sort.catch('updated'),
});

export const PREDICTION_TABS = ['affected', 'tests', 'gaps', 'unresolved', 'graph'] as const;
export type PredictionTab = (typeof PREDICTION_TABS)[number];

export const predictionSearch = z.object({
  tab: z.enum(PREDICTION_TABS).default('affected').catch('affected'),
  depth: GraphQuerySchema.shape.depth.catch(6),
  source: GraphQuerySchema.shape.source.catch(undefined),
  view: z.enum(['graph', 'list']).default('graph').catch('graph'),
  /** Selected graph node (S7); kept while it exists after a refetch. */
  node: GraphNodeIdSchema.optional().catch(undefined),
  /** Graph search (highlights matching nodes). */
  q: z.string().min(1).max(200).optional().catch(undefined),
});
