// The live dashboard handlers (B7), by endpoint ID.
import type { Auth } from '../../auth/session.js';
import { authHandlers } from './auth.js';
import { predictionHandlers } from './predictions.js';
import { prHandlers } from './prs.js';
import { repoHandlers } from './repos.js';
import type { DashboardDeps, LiveHandlers } from './types.js';

export function liveHandlers(deps: DashboardDeps, auth: Auth): LiveHandlers {
  return {
    ...authHandlers(deps, auth),
    ...repoHandlers(deps),
    ...prHandlers(deps),
    ...predictionHandlers(deps),
  };
}
