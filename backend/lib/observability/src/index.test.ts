import { Writable } from 'node:stream';

import { pino } from 'pino';
import { describe, expect, it } from 'vitest';

import {
  createLogger,
  createMetrics,
  initTelemetry,
  redactUrl,
  REDACT_PATHS,
  resolveRequestId,
} from './index.js';

describe('request IDs', () => {
  it('echoes a valid UUID and replaces anything else', () => {
    const id = '6f1c2a9e-2b8f-4c1e-9d0a-3c5b7e8f1a20';
    expect(resolveRequestId(id)).toBe(id);
    expect(resolveRequestId([id])).toBe(id);
    expect(resolveRequestId('not-a-uuid')).toMatch(/^[0-9a-f-]{36}$/);
    expect(resolveRequestId(undefined)).not.toBe(resolveRequestId(undefined));
  });
});

describe('logger redaction', () => {
  it('redacts auth headers, cookies and webhook signatures', () => {
    const lines: string[] = [];
    const sink = new Writable({
      write: (chunk: Buffer, _e, cb) => (lines.push(chunk.toString()), cb()),
    });
    const log = pino({ redact: { paths: REDACT_PATHS, censor: '[redacted]' } }, sink);
    log.info({
      req: {
        headers: {
          authorization: 'Bearer abc',
          cookie: 'ahal_session=xyz',
          'x-hub-signature-256': 'sha256=deadbeef',
        },
      },
      res: { headers: { 'set-cookie': 'ahal_session=xyz' } },
    });
    const out = lines.join('');
    expect(out).not.toContain('Bearer abc');
    expect(out).not.toContain('xyz');
    expect(out).not.toContain('deadbeef');
    expect(out).toContain('[redacted]');
  });

  it('redacts credential-shaped fields (B9)', () => {
    const lines: string[] = [];
    const sink = new Writable({
      write: (chunk: Buffer, _e, cb) => (lines.push(chunk.toString()), cb()),
    });
    const log = pino({ redact: { paths: REDACT_PATHS, censor: '[redacted]' } }, sink);
    log.info({
      token: 'ghs_top',
      install: { token: 'ghs_nested', privateKey: '-----BEGIN KEY' },
      oauth: { access_token: 'gho_a', refresh_token: 'ghr_b', clientSecret: 'cs' },
      user: { password: 'pw', login: 'visible-login' },
    });
    const out = lines.join('');
    for (const secret of ['ghs_top', 'ghs_nested', 'BEGIN KEY', 'gho_a', 'ghr_b', '"cs"', '"pw"'])
      expect(out).not.toContain(secret);
    expect(out).toContain('visible-login');
  });
});

describe('logger value scrubbing (ADR 0022)', () => {
  // Assembled at run time, so no secret scanner takes the fixtures for real credentials.
  const body = 'Ab1'.repeat(12);
  const secrets = {
    github: `ghs_${body}`,
    pat: `github_pat_${body}`,
    groq: `gsk_${body}`,
    jwt: `eyJ${body}.eyJ${body}.${body}`,
    pem: ['BEGIN', body, 'END']
      .map((p) => (p === body ? p : `-----${p} RSA PRIVATE KEY-----`))
      .join('\n'),
  };

  it('scrubs secrets from messages, errors, causes and URLs, and keeps the line valid JSON', () => {
    const lines: string[] = [];
    const destination = new Writable({
      write: (chunk: Buffer, _e, cb) => (lines.push(chunk.toString()), cb()),
    });
    const log = createLogger({ name: 'test', destination });
    for (const [name, value] of Object.entries(secrets)) {
      log.warn(`failed with ${value} for ${name}\n${value}\t${value}`);
      log.warn({ raw: JSON.stringify({ key: value }) }, name);
      log.error({ err: new Error(`outer ${value}`, { cause: new Error(`inner ${value}`) }) }, name);
      log.info({ a: { b: { c: `"${value}"` } } }, name);
    }
    log.error({ err: new Error('connect postgres://ahal:hunter2pw@db.internal:5432/ahal') });
    const out = lines.join('');
    expect(out).not.toContain(body);
    expect(out).not.toContain('hunter2pw');
    expect(out).toContain('postgres://ahal:[redacted]@db.internal:5432/ahal');
    expect(lines).toHaveLength(21);
    for (const line of lines) expect(() => JSON.parse(line) as unknown).not.toThrow();
  });
});

describe('metrics', () => {
  it('exposes default and HTTP metrics in Prometheus format', async () => {
    const m = createMetrics('test');
    m.httpRequestDuration.observe({ method: 'GET', route: '/healthz', status: '200' }, 0.01);
    const text = await m.registry.metrics();
    expect(text).toContain('ahal_process_cpu_user_seconds_total');
    expect(text).toContain('ahal_http_request_duration_seconds_bucket');
  });
});

describe('telemetry', () => {
  it('is a no-op without an OTLP endpoint', async () => {
    const t = await initTelemetry({ serviceName: 'test' });
    expect(t.enabled).toBe(false);
    await t.shutdown();
  });
});

describe('URL redaction in request logs', () => {
  it('replaces OAuth code and state values, keeps the rest', () => {
    expect(redactUrl('/api/v1/auth/github/callback?code=abc123&state=s.t&x=1')).toBe(
      '/api/v1/auth/github/callback?code=[redacted]&state=[redacted]&x=1',
    );
    expect(redactUrl('/api/v1/repos?q=code')).toBe('/api/v1/repos?q=code');
    expect(redactUrl('/health')).toBe('/health');
  });
});

describe('metrics access (S04 and the worker ops port)', () => {
  it('allows private peers, or the bearer token from anywhere', async () => {
    const { metricsAccessAllowed, isPrivateAddress } = await import('./metrics-access.js');
    expect(isPrivateAddress('10.1.2.3')).toBe(true);
    expect(isPrivateAddress('::ffff:192.168.1.1')).toBe(true);
    expect(isPrivateAddress('8.8.8.8')).toBe(false);
    expect(isPrivateAddress('not an ip')).toBe(false);
    const token = 'a'.repeat(16);
    expect(metricsAccessAllowed('127.0.0.1', undefined, undefined)).toBe(true);
    expect(metricsAccessAllowed('8.8.8.8', undefined, token)).toBe(false);
    expect(metricsAccessAllowed('8.8.8.8', `Bearer ${token}`, token)).toBe(true);
    expect(metricsAccessAllowed('8.8.8.8', `Bearer ${token}x`, token)).toBe(false);
    expect(metricsAccessAllowed('8.8.8.8', `Bearer ${token}`, undefined)).toBe(false);
    expect(metricsAccessAllowed(undefined, undefined, token)).toBe(false);
  });
});

describe('worker metrics', () => {
  it('registers the B9 series and the outcome metrics on one registry', async () => {
    const { createWorkerMetrics } = await import('./metrics.js');
    const m = createWorkerMetrics('test');
    m.checkLatency.observe(12);
    m.stageSeconds.observe({ stage: 'fetch' }, 0.2);
    m.jobs.inc({ queue: 'analyze-pr', result: 'completed' });
    m.windowsOverdue.set(2);
    const text = await m.registry.metrics();
    for (const name of [
      'ahal_check_latency_seconds_bucket',
      'ahal_analysis_stage_seconds_bucket{le="0.25",service="test",stage="fetch"} 1',
      'ahal_jobs_total{queue="analyze-pr",result="completed",service="test"} 1',
      'ahal_outcome_windows_overdue{service="test"} 2',
      'ahal_queue_jobs',
      'ahal_lifecycle_last_success_timestamp_seconds',
    ])
      expect(text).toContain(name);
  });
});
