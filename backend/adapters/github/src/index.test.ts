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

  it('keeps OAuth for B7', async () => {
    const client = {
      baseUrl: 'x',
      appId: '1',
      installationToken: () => Promise.resolve('t'),
      request: () => Promise.reject(new Error('no')),
      appRequest: () => Promise.reject(new Error('no')),
      appPage: () => Promise.reject(new Error('no')),
      download: () => Promise.reject(new Error('no')),
    };
    await expect(createGitHubAdapter(client).exchangeOAuthCode('code')).rejects.toThrow(/B7/);
  });
});
