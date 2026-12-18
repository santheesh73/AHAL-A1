// The worker's ops port (B9): GET /metrics (Prometheus, same access rule as the API's S04) and GET /healthz.
// Internal only: not part of the dashboard contract, never exposed through the public proxy.
import { createServer, type Server } from 'node:http';

import { metricsAccessAllowed, type Logger, type WorkerMetrics } from '@ahal/observability';
import { createQueue, QUEUE_NAMES, type QueueName, type Redis } from '@ahal/queues';

export interface MetricsServer {
  server: Server;
  /** The bound port (useful with port 0 in tests). */
  port: number;
  close(): Promise<void>;
}

export async function startMetricsServer(options: {
  metrics: WorkerMetrics;
  port: number;
  host?: string;
  token?: string;
  logger: Logger;
}): Promise<MetricsServer> {
  const { metrics, token } = options;
  const server = createServer((req, res) => {
    const path = (req.url ?? '/').split('?')[0];
    if (req.method !== 'GET' || (path !== '/metrics' && path !== '/healthz')) {
      res.writeHead(404, { 'content-type': 'text/plain' }).end('not found\n');
      return;
    }
    if (path === '/healthz') {
      res.writeHead(200, { 'content-type': 'application/json' }).end('{"status":"ok"}\n');
      return;
    }
    if (!metricsAccessAllowed(req.socket.remoteAddress, req.headers.authorization, token)) {
      // The same answer as an unknown path: the endpoint's existence is not disclosed.
      res.writeHead(404, { 'content-type': 'text/plain' }).end('not found\n');
      return;
    }
    metrics.registry
      .metrics()
      .then((body) =>
        res.writeHead(200, { 'content-type': metrics.registry.contentType }).end(body),
      )
      .catch((e: unknown) => {
        options.logger.error({ err: e instanceof Error ? e.message : String(e) }, 'metrics failed');
        res.writeHead(500).end();
      });
  });
  server.requestTimeout = 10_000;
  server.headersTimeout = 5_000;
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    // '::' listens on IPv6 and IPv4: Fly's private network (6PN) is IPv6-only.
    server.listen(options.port, options.host ?? '::', () => resolve());
  });
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : options.port;
  options.logger.info({ port }, 'metrics server listening');
  return {
    server,
    port,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

const SAMPLE_STATES = ['waiting', 'active', 'delayed', 'failed'] as const;

/** Samples job counts per queue and state into `ahal_queue_jobs` every `intervalMs` (default 15 s). */
export function startQueueSampler(options: {
  connection: Redis;
  metrics: WorkerMetrics;
  logger: Logger;
  queues?: readonly QueueName[];
  intervalMs?: number;
}): { sample(): Promise<void>; stop(): Promise<void> } {
  const queues = (options.queues ?? QUEUE_NAMES).map((name) => ({
    name,
    queue: createQueue(name, options.connection),
  }));
  const sample = async () => {
    for (const { name, queue } of queues) {
      const counts = await queue.getJobCounts(...SAMPLE_STATES);
      for (const state of SAMPLE_STATES)
        options.metrics.queueJobs.set({ queue: name, state }, counts[state] ?? 0);
    }
  };
  const timer = setInterval(() => {
    sample().catch((e: unknown) =>
      options.logger.warn(
        { err: e instanceof Error ? e.message : String(e) },
        'queue sample failed',
      ),
    );
  }, options.intervalMs ?? 15_000);
  timer.unref();
  return {
    sample,
    stop: async () => {
      clearInterval(timer);
      await Promise.all(queues.map(({ queue }) => queue.close()));
    },
  };
}
