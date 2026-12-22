import { describe, expect, it } from 'vitest';

import { containsSecret, REDACTED, scrubSecrets } from './secrets.js';

// Assembled at run time, so no secret scanner takes the fixtures for real credentials.
const body = 'Ab1'.repeat(12);
const pem = (edge: string) => `-----${edge} PRIVATE KEY-----`;

describe('scrubSecrets', () => {
  it('replaces credentials by shape', () => {
    for (const secret of [
      ...['ghp', 'gho', 'ghu', 'ghs', 'ghr'].map((p) => `${p}_${body}`),
      `github_pat_${body}`,
      `gsk_${body}`,
      `AKIA${'A1'.repeat(8)}`,
      `xoxb-${body}`,
      `eyJ${body}.eyJ${body}.${body}`,
      `${pem('BEGIN')}\n${body}\n${pem('END')}`,
      `${pem('BEGIN')}\n${body}`,
    ]) {
      expect(scrubSecrets(`(${secret})`)).toBe(`(${REDACTED})`);
      expect(containsSecret(secret)).toBe(true);
    }
    expect(scrubSecrets(`Authorization: Bearer ${body}`)).toBe(`Authorization: Bearer ${REDACTED}`);
    expect(scrubSecrets('redis://:s3cret@cache:6379')).toBe(`redis://:${REDACTED}@cache:6379`);
  });

  it('finds secrets after JSON or URL escaping, and in form bodies and headers', () => {
    const hidden = [
      `token:\nghp_${body}`,
      `\tgsk_${body}`,
      `x\u001bBearer ${body}`.replace('\u001b', ' '),
      `a%3Aghs_${body}`,
      JSON.stringify(JSON.stringify(`${pem('BEGIN')}\n${body}\n${pem('END')}`)),
      `Authorization: Basic ${body}`,
      JSON.stringify({ authorization: `token ${body}` }),
      `grant=x&client_secret=${body}&a=1`,
      `postgres://ahal:p/w@${body}@db.internal/ahal`,
      `https://${body}@github.com/acme/app`,
      `sk-${body}`,
      `AIza${body.slice(0, 35)}`,
      `npm_${body}`,
    ];
    for (const text of hidden)
      for (const form of [text, JSON.stringify(text)]) {
        expect(scrubSecrets(form)).not.toContain(body.slice(0, 35));
        expect(scrubSecrets(form)).toContain(REDACTED);
      }
  });

  it('leaves ordinary text alone', () => {
    for (const text of [
      'GET https://api.github.com:443/repos/acme/app',
      'commit 5c496e8626f0153692667478ec683da7d521ebd3',
      'src/gsk_helper.ts depends on verifyToken',
      'https://example.com/a:b/c@d',
      'inst_01JD8Y3A1B2C bearer of news',
      'scheme: Bearer authentication-required',
      'risk-score task-force',
    ])
      expect(scrubSecrets(text)).toBe(text);
  });

  it('stays fast on hostile input', () => {
    const started = performance.now();
    for (const unit of [pem('BEGIN'), 'a://', 'eyJaaaaaaaaa.', 'x'])
      scrubSecrets(unit.repeat(20_000));
    expect(performance.now() - started).toBeLessThan(5_000);
  });
});
