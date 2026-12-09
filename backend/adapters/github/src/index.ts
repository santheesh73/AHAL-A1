// @ahal/github — GitHub App adapter: webhook signature verification (B0), check runs, the single PR comment and the
// pure renderers (B6), and the dashboard's OAuth user client (B7).
import { verify } from '@octokit/webhooks-methods';

export * from './issues.js';

/** Verifies `X-Hub-Signature-256` (HMAC-SHA256 of the raw body). Never throws on bad input. */
export async function verifyWebhookSignature(
  secret: string,
  rawBody: string,
  signature: string | undefined,
): Promise<boolean> {
  if (!signature || !/^sha256=[0-9a-f]{64}$/.test(signature)) return false;
  try {
    return await verify(secret, rawBody, signature);
  } catch {
    return false;
  }
}

export * from './client.js';
export * from './render/index.js';
export { createGitHubAdapter } from './adapter.js';
export type { CheckRunRef, GitHubAdapter } from './adapter.js';
export * from './deliveries.js';
export * from './user-client.js';
export * from './actions.js';
