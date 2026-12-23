// Builds the OpenAPI 3.1 document from the endpoint registry (ADR 0005: Zod is the source of truth).
import { OpenAPIRegistry, OpenApiGeneratorV31 } from '@asteasolutions/zod-to-openapi';
import type { z } from 'zod';

import { endpoints, API_PREFIX, type AuthMode, type EndpointDef } from './endpoints.js';

export const CONTRACT_VERSION = '1.7.0';

const API_SERVERS = [
  { url: `http://localhost:4000${API_PREFIX}`, description: 'Local' },
  { url: `https://api.staging.ahal.dev${API_PREFIX}`, description: 'Staging' },
  { url: `https://api.ahal.dev${API_PREFIX}`, description: 'Production' },
];
const ROOT_SERVERS = API_SERVERS.map((s) => ({ ...s, url: s.url.slice(0, -API_PREFIX.length) }));

const SECURITY: Record<AuthMode, Record<string, string[]>[]> = {
  none: [],
  session: [{ sessionCookie: [] }],
  'session+csrf': [{ sessionCookie: [], csrfToken: [] }],
  admin: [{ sessionCookie: [], csrfToken: [] }],
  signature: [{ webhookSignature: [] }],
  internal: [{}, { metricsToken: [] }],
  oidc: [{ actionsOidc: [] }],
};

type AnyObject = z.ZodObject;

function registerEndpoint(registry: OpenAPIRegistry, e: EndpointDef) {
  const responses = Object.fromEntries(
    Object.entries(e.responses).map(([status, r]) => [
      status,
      {
        description: r.description,
        headers: {
          'X-Request-Id': {
            description: 'Request ID (echoed or generated).',
            schema: { type: 'string' as const },
          },
          ...Object.fromEntries(
            Object.entries(r.headers ?? {}).map(([name, h]) => [
              name,
              {
                description: h.description,
                required: h.required ?? false,
                schema: { type: 'string' as const },
              },
            ]),
          ),
        },
        ...(r.schema
          ? { content: { [r.contentType ?? 'application/json']: { schema: r.schema } } }
          : {}),
      },
    ]),
  );

  registry.registerPath({
    method: e.method.toLowerCase() as 'get' | 'post' | 'patch' | 'delete',
    path: e.path,
    operationId: e.operationId,
    summary: `${e.id} · ${e.summary}`,
    ...(e.description ? { description: e.description } : {}),
    tags: [...e.tags],
    security: SECURITY[e.auth],
    ...(e.mount === 'root' ? { servers: ROOT_SERVERS } : {}),
    request: {
      ...(e.request?.params ? { params: e.request.params as AnyObject } : {}),
      ...(e.request?.query ? { query: e.request.query as AnyObject } : {}),
      ...(e.request?.headers ? { headers: e.request.headers as AnyObject } : {}),
      ...(e.request?.body
        ? { body: { required: true, content: { 'application/json': { schema: e.request.body } } } }
        : {}),
    },
    responses,
    'x-ahal-endpoint-id': e.id,
    'x-ahal-auth': e.auth,
    'x-ahal-milestone': e.milestone,
    'x-ahal-priority': e.priority,
    'x-ahal-mock-states': [...e.mockStates],
  });
}

/** The generated OpenAPI 3.1 document. */
export type OpenApiDocument = ReturnType<OpenApiGeneratorV31['generateDocument']>;

export function buildOpenApiDocument(): OpenApiDocument {
  const registry = new OpenAPIRegistry();
  registry.registerComponent('securitySchemes', 'sessionCookie', {
    type: 'apiKey',
    in: 'cookie',
    name: 'ahal_session',
    description: 'Session cookie set by the GitHub OAuth callback (E02).',
  });
  registry.registerComponent('securitySchemes', 'csrfToken', {
    type: 'apiKey',
    in: 'header',
    name: 'X-CSRF-Token',
    description: 'Must equal csrfToken from GET /me on every POST, PATCH and DELETE.',
  });
  registry.registerComponent('securitySchemes', 'webhookSignature', {
    type: 'apiKey',
    in: 'header',
    name: 'X-Hub-Signature-256',
    description: 'HMAC-SHA256 of the raw body with the GitHub App webhook secret.',
  });
  registry.registerComponent('securitySchemes', 'metricsToken', {
    type: 'http',
    scheme: 'bearer',
    description: 'METRICS_TOKEN; not needed from private networks.',
  });
  registry.registerComponent('securitySchemes', 'actionsOidc', {
    type: 'http',
    scheme: 'bearer',
    bearerFormat: 'JWT',
    description:
      'GitHub Actions OIDC ID token (RS256, issuer token.actions.githubusercontent.com, audience `ahal`). The workflow needs `permissions: id-token: write`.',
  });
  for (const e of endpoints) registerEndpoint(registry, e);

  return new OpenApiGeneratorV31(registry.definitions).generateDocument({
    openapi: '3.1.0',
    info: {
      title: 'AHAL API',
      version: CONTRACT_VERSION,
      description:
        'AHAL dashboard API (v1) and system endpoints. Generated from the Zod schemas in shared/contracts; see Contract.md.',
    },
    servers: API_SERVERS,
    tags: [
      { name: 'auth', description: 'GitHub OAuth (E01–E03)' },
      { name: 'session', description: 'Current user (E04)' },
      { name: 'repos', description: 'Repos and overview (E05–E07)' },
      { name: 'pull-requests', description: 'PRs (E08–E09)' },
      { name: 'predictions', description: 'Reports and graphs (E10–E11)' },
      { name: 'feedback', description: 'Dismissals (E12–E13)' },
      { name: 'accuracy', description: 'Backtests and live trends (E14)' },
      { name: 'settings', description: 'Repo settings (E15–E16)' },
      { name: 'system', description: 'Backend-only endpoints at the API root (S01–S04)' },
    ],
  });
}
