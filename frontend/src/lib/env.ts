import { z } from 'zod';

/** Endpoint IDs as the registry names them (E01–E16). */
const endpointIdList = z
  .string()
  .default('')
  .transform((raw) =>
    raw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  )
  .pipe(z.array(z.string().regex(/^E\d{2}$/, 'endpoint IDs look like E04')));

export const EnvSchema = z.object({
  VITE_API_BASE_URL: z.url().default('http://localhost:4000'),
  /** Builds talk to the real API; the dev server, Vitest and the mock e2e pin `mock` (vite.config.ts). */
  // An empty value (`VITE_API_MODE=` in a copied .env) means unset, not invalid.
  VITE_API_MODE: z.preprocess(
    (v) => (v === '' ? undefined : v),
    z.enum(['mock', 'live']).default('live'),
  ),
  VITE_LIVE_ENDPOINTS: endpointIdList,
  VITE_GITHUB_APP_INSTALL_URL: z.url().default('https://github.com/apps/ahal-ai/installations/new'),
  VITE_SENTRY_DSN: z
    .string()
    .optional()
    .transform((v) => (v ? v : undefined)),
});
export type Env = z.infer<typeof EnvSchema>;

export type EnvResult = { ok: true; env: Env } | { ok: false; issues: string[] };

/** Validates a raw env object (import.meta.env in the app; a literal in tests). */
export function parseEnv(raw: Record<string, unknown>): EnvResult {
  const result = EnvSchema.safeParse(raw);
  if (result.success) return { ok: true, env: result.data };
  return {
    ok: false,
    issues: result.error.issues.map((i) => `${i.path.join('.') || '(env)'}: ${i.message}`),
  };
}

const parsed = parseEnv(import.meta.env);

/** Validation outcome, read by main.tsx to show EnvErrorScreen instead of the app. */
export const envResult: EnvResult = parsed;

/** Typed env. When validation failed the app never renders, so the defaults below are never used. */
export const env: Env = parsed.ok ? parsed.env : EnvSchema.parse({});

export const apiOrigin = env.VITE_API_BASE_URL.replace(/\/+$/, '');
export const apiBaseUrl = `${apiOrigin}/api/v1`;
