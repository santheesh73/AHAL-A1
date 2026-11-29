import { pino, type Logger, type LoggerOptions } from 'pino';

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
];

export interface LoggerConfig {
  name: string;
  level?: string;
  /** Pretty-print for local development (requires pino-pretty). */
  pretty?: boolean;
}

export function createLogger({ name, level = 'info', pretty = false }: LoggerConfig): Logger {
  const options: LoggerOptions = {
    name,
    level,
    redact: { paths: REDACT_PATHS, censor: '[redacted]' },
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
  return pino(options);
}

export type { Logger };
