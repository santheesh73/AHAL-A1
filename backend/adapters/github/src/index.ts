// @ahal/github — GitHub App adapter. B0 ships webhook signature verification; everything else is a
// typed stub implemented in B6 (checks + single comment) and B7 (OAuth).
import { verify } from '@octokit/webhooks-methods';

import type { PredictionReport } from '@ahal/contracts';
import { NotImplementedError } from '@ahal/errors';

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

export interface CheckRunRef {
  owner: string;
  repo: string;
  checkRunId: number;
}

export interface GitHubAdapter {
  /** Creates the neutral AHAL check run for a head SHA (B6). */
  createCheckRun(input: {
    installationId: number;
    owner: string;
    repo: string;
    headSha: string;
  }): Promise<CheckRunRef>;
  /** Completes the check run with the rendered report (B6). */
  completeCheckRun(ref: CheckRunRef, report: PredictionReport): Promise<void>;
  /** Creates or edits the single AHAL PR comment in place — never duplicates (B6). */
  upsertPullRequestComment(input: {
    installationId: number;
    owner: string;
    repo: string;
    prNumber: number;
    report: PredictionReport;
  }): Promise<{ commentUrl: string }>;
  /** Exchanges an OAuth code for a user token (B7). */
  exchangeOAuthCode(code: string): Promise<{ accessToken: string }>;
}

export function createGitHubAdapter(): GitHubAdapter {
  return {
    createCheckRun: () => Promise.reject(new NotImplementedError('B6', 'createCheckRun')),
    completeCheckRun: () => Promise.reject(new NotImplementedError('B6', 'completeCheckRun')),
    upsertPullRequestComment: () =>
      Promise.reject(new NotImplementedError('B6', 'upsertPullRequestComment')),
    exchangeOAuthCode: () => Promise.reject(new NotImplementedError('B7', 'exchangeOAuthCode')),
  };
}
