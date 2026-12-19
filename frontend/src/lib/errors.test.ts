import { describe, expect, it } from 'vitest';

import { ERROR_STATUS } from '@ahal/contracts';

import { ApiError, ERROR_UI_ACTION, apiErrorFromResponse, networkError, toastMessageFor } from './errors';

const problem = (status: number, code: string, extra: Record<string, unknown> = {}) => ({
  type: `https://docs.ahal.dev/errors/${code}`,
  title: 'T',
  status,
  code,
  detail: 'D',
  instance: '/x',
  requestId: 'req-1',
  ...extra,
});

describe('errors', () => {
  it('maps every contract error code to a UI action', () => {
    for (const code of Object.keys(ERROR_STATUS)) {
      expect(ERROR_UI_ACTION).toHaveProperty(code);
    }
  });

  it('parses problem+json', () => {
    const res = new Response(null, { status: 409 });
    const err = apiErrorFromResponse(res, problem(409, 'conflict', { existingDismissalId: 'dis_1' }));
    expect(err).toBeInstanceOf(ApiError);
    expect(err.code).toBe('conflict');
    expect(err.detail).toBe('D');
    expect(err.requestId).toBe('req-1');
    expect(err.existingDismissalId).toBe('dis_1');
    expect(err.uiAction).toBe('inline');
    expect(err.isRetryable).toBe(false);
  });

  it('falls back cleanly when the body is not problem+json', () => {
    const res = new Response(null, {
      status: 502,
      statusText: 'Bad Gateway',
      headers: { 'X-Request-Id': 'req-2' },
    });
    const err = apiErrorFromResponse(res, '<html>oops</html>');
    expect(err.code).toBe('unknown');
    expect(err.status).toBe(502);
    expect(err.requestId).toBe('req-2');
    expect(err.isRetryable).toBe(true);
  });

  it('reads Retry-After and words the rate-limit toast', () => {
    const res = new Response(null, { status: 429, headers: { 'Retry-After': '12' } });
    const err = apiErrorFromResponse(res, problem(429, 'rate_limited'));
    expect(err.retryAfter).toBe(12);
    expect(toastMessageFor(err, { retrying: true })).toBe('Too many requests. Retrying in 12s');
    // Mutations are not retried, so their toast must not promise a retry.
    expect(toastMessageFor(err)).toBe('Too many requests. Try again in 12s');
  });

  it('unknown codes become unknown, network errors are retryable', () => {
    const err = apiErrorFromResponse(new Response(null, { status: 400 }), problem(400, 'new_code'));
    expect(err.code).toBe('unknown');
    expect(networkError(new TypeError('x')).isRetryable).toBe(true);
    expect(toastMessageFor(apiErrorFromResponse(new Response(null, { status: 410 }), problem(410, 'undo_window_expired')))).toBe(
      'Undo window has passed',
    );
  });
});
