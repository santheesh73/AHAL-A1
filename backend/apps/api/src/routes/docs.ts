// Non-production only: GET /api/v1/openapi.json and Swagger UI at /docs (static, from the contract).
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import type { FastifyInstance } from 'fastify';

import { API_PREFIX, buildOpenApiDocument } from '@ahal/contracts';

export async function registerDocsRoutes(app: FastifyInstance): Promise<void> {
  const document = buildOpenApiDocument();
  await app.register(swagger, { mode: 'static', specification: { document: document as never } });
  await app.register(swaggerUi, { routePrefix: '/docs', staticCSP: true });
  app.get(`${API_PREFIX}/openapi.json`, { config: { rateLimit: false } }, () => document);
}
