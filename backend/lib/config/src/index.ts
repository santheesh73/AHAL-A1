// @ahal/config — Zod-validated environment loading. Fails fast with a readable list of missing or
// invalid variables. Error messages name variables only; secret values are never printed.
import { z } from 'zod';

/** Empty strings (e.g. `FOO=` in .env) count as "not set". */
const optional = <T extends z.ZodType>(schema: T) =>
  z.preprocess((v) => (v === '' ? undefined : v), schema.optional());
const required = <T extends z.ZodType>(schema: T) =>
  z.preprocess((v) => (v === '' ? undefined : v), schema);

const bool = (def: boolean) =>
  z
    .preprocess(
      (v) => (v === '' || v === undefined ? String(def) : v),
      z.enum(['true', 'false', '1', '0']),
    )
    .transform((v) => v === 'true' || v === '1');

const port = (def: number) =>
  z.preprocess(
    (v) => (v === '' || v === undefined ? def : v),
    z.coerce.number().int().min(1).max(65535),
  );

const base = {
  NODE_ENV: z.preprocess(
    (v) => (v === '' ? undefined : v),
    z.enum(['development', 'test', 'production']).default('development'),
  ),
  LOG_LEVEL: z.preprocess(
    (v) => (v === '' ? undefined : v),
    z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  ),
  OTEL_EXPORTER_OTLP_ENDPOINT: optional(z.url()),
};

export const DbEnvSchema = z.object({
  DATABASE_URL: required(z.string().regex(/^postgres(ql)?:\/\//, 'must be a postgres:// URL')),
});

export const RedisEnvSchema = z.object({
  REDIS_URL: required(z.string().regex(/^rediss?:\/\//, 'must be a redis:// URL')),
});

/** Variables whose values must never appear in logs or errors. */
export const SECRET_VARS = [
  'SESSION_SECRET',
  'GITHUB_WEBHOOK_SECRET',
  'GITHUB_CLIENT_SECRET',
  'METRICS_TOKEN',
  'DATABASE_URL',
  'REDIS_URL',
  'GROQ_API_KEY',
] as const;

/**
 * A base URL that carries a credential (GitHub, Groq): HTTPS only, except for localhost (local fakes are plain HTTP).
 */
const githubUrl = (def: string) =>
  z.preprocess(
    (v) => (v === '' || v === undefined ? def : v),
    z.url().refine((u) => {
      const { protocol, hostname } = new URL(u);
      return (
        protocol === 'https:' ||
        (protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(hostname))
      );
    }, 'must be an https:// URL (http:// only for localhost)'),
  );

export const ApiEnvSchema = z
  .object({
    ...base,
    ...DbEnvSchema.shape,
    ...RedisEnvSchema.shape,
    API_PORT: port(4000),
    /** Listen address: '::' (dual-stack, the default; Fly.io's private network is IPv6), or e.g. 0.0.0.0 on IPv4-only hosts. */
    API_HOST: z.preprocess(
      (v) => (v === '' || v === undefined ? '::' : v),
      z.union([z.ipv4(), z.ipv6(), z.literal('localhost')]),
    ),
    WEB_ORIGIN: required(z.url()),
    SESSION_SECRET: required(z.string().min(32, 'must be at least 32 characters')),
    GITHUB_APP_ID: optional(z.string().regex(/^\d+$/, 'must be numeric')),
    GITHUB_APP_PRIVATE_KEY_PATH: optional(z.string()),
    GITHUB_WEBHOOK_SECRET: required(z.string().min(1)),
    /** B7: the dashboard API is live only with the App's OAuth client ID and secret (else 501, or mocks). */
    GITHUB_CLIENT_ID: optional(z.string()),
    GITHUB_CLIENT_SECRET: optional(z.string()),
    /** OAuth base URL (`/login/oauth/*`): github.com, a GitHub Enterprise Server host, or a local fake. */
    GITHUB_OAUTH_URL: githubUrl('https://github.com'),
    /** REST base URL for the user's installation listings. */
    GITHUB_API_URL: githubUrl('https://api.github.com'),
    /** B11: issuer of the GitHub Actions OIDC tokens S05/S06 accept (JWKS at <issuer>/.well-known/jwks). */
    ACTIONS_OIDC_ISSUER: githubUrl('https://token.actions.githubusercontent.com'),
    /** B11: the `aud` the Actions request their OIDC token with. */
    ACTIONS_OIDC_AUDIENCE: z.preprocess(
      (v) => (v === '' || v === undefined ? 'ahal' : v),
      z.string().min(1).max(200),
    ),
    API_SERVE_MOCKS: bool(false),
    /**
     * Dev only: this GitHub login sees the seeded mock world (`pnpm db:seed:mock-world`) as an admin, without GitHub
     * confirming access. Sign-in stays real OAuth. Refused in production.
     */
    SEED_USER_GITHUB_LOGIN: optional(
      z.string().regex(/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/, 'must be a GitHub login'),
    ),
    METRICS_TOKEN: optional(z.string().min(16, 'must be at least 16 characters')),
    /** Number of reverse-proxy hops to trust for the client IP (0 = trust none). */
    TRUST_PROXY: z.preprocess(
      (v) => (v === '' || v === undefined ? 0 : v),
      z.coerce.number().int().min(0).max(5),
    ),
  })
  .superRefine((env, ctx) => {
    if (env.API_SERVE_MOCKS && env.NODE_ENV === 'production')
      ctx.addIssue({
        code: 'custom',
        path: ['API_SERVE_MOCKS'],
        message: 'must be false when NODE_ENV=production',
      });
    if (env.SEED_USER_GITHUB_LOGIN !== undefined && env.NODE_ENV === 'production')
      ctx.addIssue({
        code: 'custom',
        path: ['SEED_USER_GITHUB_LOGIN'],
        message: 'must be unset when NODE_ENV=production',
      });
    if ((env.GITHUB_CLIENT_ID === undefined) !== (env.GITHUB_CLIENT_SECRET === undefined))
      ctx.addIssue({
        code: 'custom',
        path: ['GITHUB_CLIENT_ID'],
        message: 'GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET must be set together (dashboard login)',
      });
  });
export type ApiConfig = z.infer<typeof ApiEnvSchema>;

export const WorkerEnvSchema = z
  .object({
    ...base,
    ...RedisEnvSchema.shape,
    WORKER_CONCURRENCY: z.preprocess(
      (v) => (v === '' || v === undefined ? 4 : v),
      z.coerce.number().int().min(1).max(64),
    ),
    /** B6: the GitHub App pipeline runs only when the database and the App credentials are all set. */
    DATABASE_URL: optional(z.string().regex(/^postgres(ql)?:\/\//, 'must be a postgres:// URL')),
    GITHUB_APP_ID: optional(z.string().regex(/^\d+$/, 'must be numeric')),
    GITHUB_APP_PRIVATE_KEY_PATH: optional(z.string()),
    /**
     * REST base URL (GitHub Enterprise Server, or a local fake in tests). HTTPS only, except for localhost: the App
     * JWT and installation tokens travel on it.
     */
    GITHUB_API_URL: githubUrl('https://api.github.com'),
    /** Where repository mirrors and job checkouts live (default: the OS temp directory). */
    AHAL_WORKDIR: optional(z.string()),
    /** B9 ops port: GET /metrics and /healthz (0 = off). Internal only. */
    WORKER_METRICS_PORT: z.preprocess(
      (v) => (v === '' || v === undefined ? 9465 : v),
      z.coerce.number().int().min(0).max(65535),
    ),
    /** B9: wall-clock budget of one PR analysis (ms). */
    ANALYSIS_DEADLINE_MS: z.preprocess(
      (v) => (v === '' || v === undefined ? 480_000 : v),
      z.coerce.number().int().min(10_000).max(3_600_000),
    ),
    /** B9: bytes of source read per analysis; files past it are reported (`parse_timeout`), not parsed. */
    ANALYSIS_MAX_SOURCE_BYTES: z.preprocess(
      (v) => (v === '' || v === undefined ? 100_000_000 : v),
      z.coerce.number().int().min(1_000_000),
    ),
    /** Bearer token for /metrics from outside the private network (same rule as the API's S04). */
    METRICS_TOKEN: optional(z.string().min(16, 'must be at least 16 characters')),
    /**
     * B10: the provider behind the LLM summary (off when unset). Only repositories with `llmSummary` on send
     * anything, and only computed facts (paths, symbol names, numbers): docs/security-review.md.
     */
    LLM_PROVIDER: optional(z.enum(['groq'])),
    /** Groq API key, or a file holding it (a mounted secret). Exactly one when LLM_PROVIDER=groq. */
    GROQ_API_KEY: optional(z.string().min(8, 'must be at least 8 characters')),
    GROQ_API_KEY_FILE: optional(z.string()),
    /** The Groq model ID; no default (the operator chooses it). */
    GROQ_MODEL: optional(z.string().regex(/^[\w./:-]+$/, 'must be a model ID')),
    /** OpenAI-compatible base URL. HTTPS only, except for localhost (the key travels on it). */
    GROQ_API_URL: githubUrl('https://api.groq.com/openai/v1'),
    /** Per-call LLM timeout (ms); the request is aborted when it fires. */
    LLM_TIMEOUT_MS: z.preprocess(
      (v) => (v === '' || v === undefined ? 20_000 : v),
      z.coerce.number().int().min(1_000).max(120_000),
    ),
  })
  .superRefine((env, ctx) => {
    if (env.LLM_PROVIDER === 'groq') {
      if (env.GROQ_MODEL === undefined)
        ctx.addIssue({
          code: 'custom',
          path: ['GROQ_MODEL'],
          message: 'is required when LLM_PROVIDER=groq',
        });
      if ((env.GROQ_API_KEY === undefined) === (env.GROQ_API_KEY_FILE === undefined))
        ctx.addIssue({
          code: 'custom',
          path: ['GROQ_API_KEY'],
          message: 'or GROQ_API_KEY_FILE (exactly one) is required when LLM_PROVIDER=groq',
        });
    }
    const set = [env.DATABASE_URL, env.GITHUB_APP_ID, env.GITHUB_APP_PRIVATE_KEY_PATH].filter(
      (v) => v !== undefined,
    ).length;
    if (set !== 0 && set !== 3)
      ctx.addIssue({
        code: 'custom',
        path: ['GITHUB_APP_ID'],
        message:
          'DATABASE_URL, GITHUB_APP_ID and GITHUB_APP_PRIVATE_KEY_PATH must be set together (GitHub App pipeline)',
      });
  });
export type WorkerConfig = z.infer<typeof WorkerEnvSchema>;

export class ConfigError extends Error {
  override readonly name = 'ConfigError';
  constructor(readonly problems: string[]) {
    super(`Invalid environment configuration:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
  }
}

/** Parses `env` with `schema`; throws ConfigError listing every bad variable (names only, never values). */
export function loadConfig<S extends z.ZodType>(
  schema: S,
  env: Record<string, string | undefined> = process.env,
): z.infer<S> {
  const result = schema.safeParse(env);
  if (result.success) return result.data;
  const problems = result.error.issues.map((issue) => {
    const name = issue.path.join('.') || '(environment)';
    const missing = issue.code === 'invalid_type' && issue.input === undefined;
    return missing
      ? `${name} is required but not set`
      : `${name} ${issue.message.replace(/^Invalid input: /, '')}`;
  });
  throw new ConfigError([...new Set(problems)].sort());
}

export const loadApiConfig = (env?: Record<string, string | undefined>) =>
  loadConfig(ApiEnvSchema, env);
export const loadWorkerConfig = (env?: Record<string, string | undefined>) =>
  loadConfig(WorkerEnvSchema, env);
export const loadDbConfig = (env?: Record<string, string | undefined>) =>
  loadConfig(DbEnvSchema, env);
