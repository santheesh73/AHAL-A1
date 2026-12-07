import { Writable } from 'node:stream';

import { pino } from 'pino';
import { describe, expect, it } from 'vitest';

import {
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
