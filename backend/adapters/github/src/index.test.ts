import { sign } from '@octokit/webhooks-methods';
import { describe, expect, it } from 'vitest';

import { createGitHubAdapter, verifyWebhookSignature } from './index.js';

describe('@ahal/github', () => {
  it('verifies webhook signatures', async () => {
    const body = JSON.stringify({ action: 'opened' });
    const signature = await sign('secret', body);
    expect(await verifyWebhookSignature('secret', body, signature)).toBe(true);
    expect(await verifyWebhookSignature('other', body, signature)).toBe(false);
    expect(await verifyWebhookSignature('secret', `${body} `, signature)).toBe(false);
    expect(await verifyWebhookSignature('secret', body, undefined)).toBe(false);
    expect(await verifyWebhookSignature('secret', body, 'sha1=abc')).toBe(false);
  });

  it('stubs the B6/B7 operations', async () => {
    const gh = createGitHubAdapter();
    await expect(
      gh.createCheckRun({ installationId: 1, owner: 'o', repo: 'r', headSha: 'a' }),
    ).rejects.toThrow(/B6/);
    await expect(gh.exchangeOAuthCode('code')).rejects.toThrow(/B7/);
  });
});
