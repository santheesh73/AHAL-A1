// Error and not-found handlers: everything leaves as problem+json; stack traces never leak.
import type { FastifyError, FastifyInstance } from 'fastify';
import {
  hasZodFastifySchemaValidationErrors,
  isResponseSerializationError,
} from 'fastify-type-provider-zod';

import type { FieldError } from '@ahal/contracts';
import { isNotImplementedError } from '@ahal/errors';

import { HttpProblem, sendProblem } from '../problem.js';

const toFieldErrors = (error: FastifyError): FieldError[] =>
  (error.validation ?? []).map((v) => ({
    path: v.instancePath
      ? v.instancePath.replace(/^\//, '').replaceAll('/', '.')
      : (error.validationContext ?? ''),
    message: v.message ?? 'Invalid value',
  }));

export function registerErrorHandling(app: FastifyInstance): void {
  app.setErrorHandler((error: FastifyError, request, reply) => {
    if (hasZodFastifySchemaValidationErrors(error)) {
      const fields = toFieldErrors(error);
      const invalid = request.routeOptions.config.endpoint?.invalidRequest;
      const detail =
        fields.map((f) => (f.path ? `${f.path}: ${f.message}` : f.message)).join('; ') ||
        'Invalid request';
      if (invalid && invalid.code !== 'validation_failed')
        return sendProblem(reply, invalid.code, detail);
      return sendProblem(reply, 'validation_failed', detail, {
        errors: fields.length ? fields : [{ path: '', message: detail }],
      });
    }
    if (error instanceof HttpProblem)
      return sendProblem(reply, error.code, error.detail, error.extras);
    if (isNotImplementedError(error))
      return sendProblem(reply, 'not_implemented', `Planned for milestone ${error.milestone}`);
    if (isResponseSerializationError(error)) {
      request.log.error(
        { err: error, cause: error.cause.issues },
        'response failed its contract schema',
      );
      return sendProblem(reply, 'internal', 'An unexpected error occurred.');
    }
    const status = error.statusCode ?? 500;
    if (status === 404)
      return sendProblem(reply, 'not_found', 'The requested resource does not exist.');
    if (status === 429) return sendProblem(reply, 'rate_limited', error.message);
    if (status >= 400 && status < 500) return sendProblem(reply, 'bad_request', error.message);
    request.log.error({ err: error }, 'unhandled error');
    return sendProblem(reply, 'internal', 'An unexpected error occurred.');
  });

  app.setNotFoundHandler((_request, reply) =>
    sendProblem(reply, 'not_found', 'The requested resource does not exist.'),
  );
}
