// What the live dashboard routes (B7) need, and the handler map registerDashboardRoutes serves from.
import type { FastifyReply, FastifyRequest } from 'fastify';

import type { AuthDeps } from '../../auth/session.js';

export interface DashboardDeps extends AuthDeps {
  /** The web app's origin: OAuth redirects go to `{webOrigin}{returnTo}`. */
  webOrigin: string;
}

export type LiveHandler = (request: FastifyRequest, reply: FastifyReply) => Promise<unknown>;

/** Live handlers by endpoint ID (`E01`…`E16`). */
export type LiveHandlers = Partial<Record<string, LiveHandler>>;
