import { pino, type DestinationStream, type Logger, type LoggerOptions } from 'pino';

import { scrubSecrets } from '@ahal/errors';

/** Header/field paths that must never reach logs (B0 rule: redact auth, cookies and webhook signatures). */
export const REDACT_PATHS = [
  'authorization',
  'cookie',
  'set-cookie',
  'x-hub-signature-256',
  'x-csrf-token',
  '*.authorization',
  '*.cookie',
  '*["set-cookie"]',
  '*["x-hub-signature-256"]',
  '*["x-csrf-token"]',
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers["x-hub-signature-256"]',
  'req.headers["x-csrf-token"]',
  'res.headers["set-cookie"]',
  'headers.authorization',
  'headers.cookie',
  'headers["set-cookie"]',
  'headers["x-hub-signature-256"]',
  // B9 security review: credential-shaped fields, at the top level and one level down (defence in depth: no code logs
  // them today). Pino's `*` matches one level.
  ...[
    'token',
    'accessToken',
    'refreshToken',
    'access_token',
    'refresh_token',
    'privateKey',
    'clientSecret',
    'client_secret',
    'secret',
    'password',
  ].flatMap((k) => [k, `*.${k}`]),
];

/** Query parameters whose values never reach logs (the OAuth callback's code and state, B7). */
export const REDACT_QUERY_PARAMS = ['code', 'state', 'token', 'access_token', 'refresh_token'];

/** `url` with the values of REDACT_QUERY_PARAMS replaced by `[redacted]`. */
export function redactUrl(url: string): string {
  const q = url.indexOf('?');
  if (q < 0) return url;
  const params = url
    .slice(q + 1)
    .split('&')
    .map((p) => {
      const eq = p.indexOf('=');
      const key = decodeURIComponentSafe(eq < 0 ? p : p.slice(0, eq));
      return eq >= 0 && REDACT_QUERY_PARAMS.includes(key) ? `${p.slice(0, eq)}=[redacted]` : p;
    });
  return `${url.slice(0, q)}?${params.join('&')}`;
}

function decodeURIComponentSafe(s: string): string {
  try {
    return decodeURIComponent(s.replace(/\+/g, ' '));
  } catch {
    return s;
  }
}

/**
 * Fastify's request serializer (method, url, host, remote address and port) with sensitive query values redacted.
 * Fastify merges a logger instance's serializers over its own, so this one wins.
 */
const req = (r: {
  method?: string;
  url?: string;
  headers?: Record<string, string | string[] | undefined>;
  host?: string;
  ip?: string;
  socket?: { remotePort?: number };
}) => ({
  method: r.method,
  url: r.url === undefined ? undefined : redactUrl(r.url),
  version: r.headers?.['accept-version'],
  host: r.host,
  remoteAddress: r.ip,
  remotePort: r.socket?.remotePort,
});

export interface LoggerConfig {
  name: string;
  level?: string;
  /** Pretty-print for local development (requires pino-pretty). */
  pretty?: boolean;
  /** Where lines go (default stdout); ignored with `pretty`. */
  destination?: DestinationStream;
}

export function createLogger({
  name,
  level = 'info',
  pretty = false,
  destination,
}: LoggerConfig): Logger {
  const options: LoggerOptions = {
    name,
    level,
    redact: { paths: REDACT_PATHS, censor: '[redacted]' },
    serializers: { req },
    // Second layer, by value: a credential inside a message, an error or a stack is scrubbed from the finished line.
    hooks: { streamWrite: scrubSecrets },
    base: { service: name },
    timestamp: pino.stdTimeFunctions.isoTime,
    ...(pretty
      ? {
          transport: {
            target: 'pino-pretty',
            options: { colorize: true, translateTime: 'SYS:HH:MM:ss' },
          },
        }
      : {}),
  };
  return destination && !pretty ? pino(options, destination) : pino(options);
}

export type { Logger };
