import { describe, expect, it } from 'vitest';

import { createLogger, createWorkerMetrics } from '@ahal/observability';

import { startMetricsServer } from './metrics-server.js';

describe('worker metrics server', () => {
  it('serves /healthz and /metrics to a private peer, 404 elsewhere', async () => {
    const metrics = createWorkerMetrics('worker');
    metrics.jobs.inc({ queue: 'analyze-pr', result: 'completed' });
    const srv = await startMetricsServer({
      metrics,
      port: 0,
      host: '127.0.0.1',
      logger: createLogger({ name: 'test', level: 'silent' }),
    });
    try {
      const base = `http://127.0.0.1:${srv.port}`;
      const health = await fetch(`${base}/healthz`);
      expect(health.status).toBe(200);
      expect(await health.json()).toEqual({ status: 'ok' });
      const m = await fetch(`${base}/metrics`);
      expect(m.status).toBe(200);
      expect(m.headers.get('content-type')).toContain('text/plain');
      expect(await m.text()).toContain(
        'ahal_jobs_total{queue="analyze-pr",result="completed",service="worker"} 1',
      );
      expect((await fetch(`${base}/other`)).status).toBe(404);
      expect((await fetch(`${base}/metrics`, { method: 'POST' })).status).toBe(404);
    } finally {
      await srv.close();
    }
  });
});
