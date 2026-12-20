import { describe, expect, it } from 'vitest';

import { ConfigError, loadApiConfig, loadWorkerConfig } from './index.js';

const valid = {
  NODE_ENV: 'test',
  DATABASE_URL: 'postgres://ahal:ahal@localhost:5432/ahal',
  REDIS_URL: 'redis://localhost:6379',
  WEB_ORIGIN: 'http://localhost:5173',
  SESSION_SECRET: 's'.repeat(32),
  GITHUB_WEBHOOK_SECRET: 'super-secret-webhook-value',
};

describe('loadApiConfig', () => {
  it('parses a valid environment with defaults', () => {
    const c = loadApiConfig({ ...valid, GITHUB_APP_ID: '', METRICS_TOKEN: '' });
    expect(c.API_PORT).toBe(4000);
    expect(c.API_SERVE_MOCKS).toBe(false);
    expect(c.GITHUB_APP_ID).toBeUndefined();
    expect(c.LOG_LEVEL).toBe('info');
    expect(c.TRUST_PROXY).toBe(0);
  });

  it('lists every missing or invalid variable, never their values', () => {
    try {
      loadApiConfig({
        SESSION_SECRET: 'tooShortSecretValue',
        API_PORT: 'abc',
        WEB_ORIGIN: 'not a url',
      });
      expect.fail('should throw');
    } catch (e) {
      expect(e).toBeInstanceOf(ConfigError);
      const msg = (e as ConfigError).message;
      expect(msg).toContain('DATABASE_URL is required but not set');
      expect(msg).toContain('GITHUB_WEBHOOK_SECRET is required but not set');
      expect(msg).toContain('SESSION_SECRET');
      expect(msg).toContain('API_PORT');
      expect(msg).toContain('WEB_ORIGIN');
      expect(msg).not.toContain('tooShortSecretValue');
    }
  });

  it('listens on :: by default and accepts an IPv4 address', () => {
    expect(loadApiConfig(valid).API_HOST).toBe('::');
    expect(loadApiConfig({ ...valid, API_HOST: '0.0.0.0' }).API_HOST).toBe('0.0.0.0');
    expect(() => loadApiConfig({ ...valid, API_HOST: 'example.com' })).toThrow(/API_HOST/);
  });

  it('refuses API_SERVE_MOCKS in production', () => {
    expect(() =>
      loadApiConfig({ ...valid, NODE_ENV: 'production', API_SERVE_MOCKS: 'true' }),
    ).toThrow(/API_SERVE_MOCKS must be false when NODE_ENV=production/);
    expect(loadApiConfig({ ...valid, API_SERVE_MOCKS: 'true' }).API_SERVE_MOCKS).toBe(true);
  });

  it('accepts SEED_USER_GITHUB_LOGIN outside production only', () => {
    expect(
      loadApiConfig({ ...valid, SEED_USER_GITHUB_LOGIN: 'dev-user' }).SEED_USER_GITHUB_LOGIN,
    ).toBe('dev-user');
    expect(() =>
      loadApiConfig({ ...valid, NODE_ENV: 'production', SEED_USER_GITHUB_LOGIN: 'dev-user' }),
    ).toThrow(/SEED_USER_GITHUB_LOGIN must be unset when NODE_ENV=production/);
    expect(() => loadApiConfig({ ...valid, SEED_USER_GITHUB_LOGIN: 'not a login' })).toThrow(
      /SEED_USER_GITHUB_LOGIN/,
    );
  });

  it('defaults the Actions OIDC issuer and audience; http only for a local fake issuer', () => {
    const c = loadApiConfig(valid);
    expect([c.ACTIONS_OIDC_ISSUER, c.ACTIONS_OIDC_AUDIENCE]).toEqual([
      'https://token.actions.githubusercontent.com',
      'ahal',
    ]);
    expect(
      loadApiConfig({ ...valid, ACTIONS_OIDC_ISSUER: 'http://127.0.0.1:4011' }).ACTIONS_OIDC_ISSUER,
    ).toBe('http://127.0.0.1:4011');
    expect(() =>
      loadApiConfig({ ...valid, ACTIONS_OIDC_ISSUER: 'http://oidc.example.com' }),
    ).toThrow(/ACTIONS_OIDC_ISSUER/);
  });

  it('needs the OAuth client ID and secret together, and https GitHub URLs', () => {
    const c = loadApiConfig(valid);
    expect([c.GITHUB_OAUTH_URL, c.GITHUB_API_URL]).toEqual([
      'https://github.com',
      'https://api.github.com',
    ]);
    expect(() => loadApiConfig({ ...valid, GITHUB_CLIENT_ID: 'Iv1.x' })).toThrow(
      /must be set together/,
    );
    expect(
      loadApiConfig({ ...valid, GITHUB_CLIENT_ID: 'Iv1.x', GITHUB_CLIENT_SECRET: 's' })
        .GITHUB_CLIENT_ID,
    ).toBe('Iv1.x');
    expect(() => loadApiConfig({ ...valid, GITHUB_OAUTH_URL: 'http://ghe.example.com' })).toThrow(
      /https/,
    );
    expect(
      loadApiConfig({ ...valid, GITHUB_OAUTH_URL: 'http://localhost:9' }).GITHUB_OAUTH_URL,
    ).toBe('http://localhost:9');
  });
});

describe('loadWorkerConfig', () => {
  it('defaults concurrency to 4 and bounds it', () => {
    expect(loadWorkerConfig({ REDIS_URL: 'redis://localhost:6379' }).WORKER_CONCURRENCY).toBe(4);
    expect(loadWorkerConfig({ REDIS_URL: 'redis://x' }).GITHUB_API_URL).toBe(
      'https://api.github.com',
    );
    // Tokens travel on this URL: https, or http to localhost only.
    expect(() =>
      loadWorkerConfig({ REDIS_URL: 'redis://x', GITHUB_API_URL: 'http://ghe.example.com/api/v3' }),
    ).toThrow(/https/);
    expect(
      loadWorkerConfig({ REDIS_URL: 'redis://x', GITHUB_API_URL: 'http://127.0.0.1:9999' })
        .GITHUB_API_URL,
    ).toBe('http://127.0.0.1:9999');
    const app = {
      REDIS_URL: 'redis://x',
      DATABASE_URL: 'postgres://a@b/c',
      GITHUB_APP_ID: '123',
      GITHUB_APP_PRIVATE_KEY_PATH: '/k.pem',
    };
    expect(loadWorkerConfig(app).GITHUB_APP_ID).toBe('123');
    expect(() => loadWorkerConfig({ ...app, GITHUB_APP_ID: '' })).toThrow(/must be set together/);
    expect(() => loadWorkerConfig({ REDIS_URL: 'redis://x', WORKER_CONCURRENCY: '0' })).toThrow(
      ConfigError,
    );
  });

  it('LLM provider: off by default; groq needs a model and exactly one key source, over https', () => {
    const w = { REDIS_URL: 'redis://x' };
    expect(loadWorkerConfig(w)).toMatchObject({
      GROQ_API_URL: 'https://api.groq.com/openai/v1',
      LLM_TIMEOUT_MS: 20_000,
    });
    expect(loadWorkerConfig(w).LLM_PROVIDER).toBeUndefined();
    const groq = {
      ...w,
      LLM_PROVIDER: 'groq',
      GROQ_MODEL: 'some-model',
      GROQ_API_KEY: 'k'.repeat(20),
    };
    expect(loadWorkerConfig(groq).GROQ_MODEL).toBe('some-model');
    expect(() => loadWorkerConfig({ ...groq, GROQ_MODEL: '' })).toThrow(/GROQ_MODEL is required/);
    expect(() => loadWorkerConfig({ ...groq, GROQ_API_KEY: '' })).toThrow(/GROQ_API_KEY_FILE/);
    expect(() => loadWorkerConfig({ ...groq, GROQ_API_KEY_FILE: '/run/key' })).toThrow(
      /exactly one/,
    );
    expect(() => loadWorkerConfig({ ...groq, GROQ_API_URL: 'http://groq.example.com' })).toThrow(
      /https/,
    );
    expect(() => loadWorkerConfig({ ...w, LLM_PROVIDER: 'other' })).toThrow(ConfigError);
    // The key never appears in an error.
    try {
      loadWorkerConfig({ ...groq, GROQ_API_KEY: 'secret-1', GROQ_MODEL: '' });
    } catch (e) {
      expect(String(e)).not.toContain('secret-1');
    }
  });
});
