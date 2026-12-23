import type { ErrorCode, FieldError, ProblemDetails } from '@ahal/contracts';

/**
 * `code` of a failed call: a contract ErrorCode, or one of two client-side codes for failures that
 * never produced a problem+json body.
 */
export type ApiErrorCode = ErrorCode | 'network_error' | 'unknown';

/** How the UI reacts to an error code (docs/frontend-spec.md §10, FRONTEND-KICKOFF-CC §5.2). */
export type ErrorUiAction =
  | 'redirect_login'
  | 'forbidden'
  | 'retry_csrf'
  | 'not_found'
  | 'inline'
  | 'toast'
  | 'reload_dialog'
  | 'field_errors'
  | 'error_state'
  | 'login_error';

export const ERROR_UI_ACTION: Record<ApiErrorCode, ErrorUiAction> = {
  bad_request: 'login_error',
  invalid_oauth_state: 'login_error',
  unauthenticated: 'redirect_login',
  invalid_signature: 'error_state',
  forbidden: 'forbidden',
  csrf_failed: 'retry_csrf',
  not_found: 'not_found',
  conflict: 'inline',
  gate_not_met: 'inline',
  undo_window_expired: 'toast',
  precondition_failed: 'reload_dialog',
  validation_failed: 'field_errors',
  rate_limited: 'toast',
  internal: 'error_state',
  not_implemented: 'error_state',
  unavailable: 'error_state',
  network_error: 'error_state',
  unknown: 'error_state',
};

/** A 503 asking for a longer wait than this is not retried: the error says when to try again. */
export const MAX_UNAVAILABLE_WAIT_S = 30;

/** A failed API call. Branch on `code`, never on `detail` text. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: ApiErrorCode;
  readonly title: string;
  readonly detail: string;
  readonly requestId: string | null;
  readonly errors: FieldError[] | undefined;
  readonly existingDismissalId: string | undefined;
  /** Seconds from `Retry-After` (429, 503), when sent. */
  readonly retryAfter: number | null;
  /** The request was given up after `REQUEST_TIMEOUT_MS`: a write may or may not have been stored. */
  readonly timedOut: boolean;

  constructor(init: {
    status: number;
    code: ApiErrorCode;
    title: string;
    detail: string;
    requestId?: string | null;
    errors?: FieldError[];
    existingDismissalId?: string;
    retryAfter?: number | null;
    timedOut?: boolean;
  }) {
    super(`${init.status} ${init.code}: ${init.detail}`);
    this.name = 'ApiError';
    this.status = init.status;
    this.code = init.code;
    this.title = init.title;
    this.detail = init.detail;
    this.requestId = init.requestId ?? null;
    this.errors = init.errors;
    this.existingDismissalId = init.existingDismissalId;
    this.retryAfter = init.retryAfter ?? null;
    this.timedOut = init.timedOut ?? false;
  }

  get uiAction(): ErrorUiAction {
    return ERROR_UI_ACTION[this.code];
  }

  /** A 503 that asks to wait longer than the app does on its own. */
  get isLongWait(): boolean {
    return this.code === 'unavailable' && (this.retryAfter ?? 0) > MAX_UNAVAILABLE_WAIT_S;
  }

  /** 5xx and network failures are worth retrying; 4xx and timeouts (30 s each) are not. */
  get isRetryable(): boolean {
    if (this.timedOut) return false;
    return this.status === 0 || this.status >= 500;
  }
}

const KNOWN_CODES = new Set<string>(Object.keys(ERROR_UI_ACTION));

function isProblemDetails(body: unknown): body is ProblemDetails {
  if (typeof body !== 'object' || body === null) return false;
  const b = body as Record<string, unknown>;
  return typeof b.code === 'string' && typeof b.status === 'number' && typeof b.title === 'string';
}

function parseRetryAfter(value: string | null): number | null {
  if (!value) return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, Math.round(seconds));
  const date = Date.parse(value);
  return Number.isNaN(date) ? null : Math.max(0, Math.round((date - Date.now()) / 1000));
}

/** Builds an ApiError from a non-2xx response and its parsed body (problem+json or anything else). */
export function apiErrorFromResponse(response: Response, body: unknown): ApiError {
  const retryAfter = parseRetryAfter(response.headers.get('Retry-After'));
  if (isProblemDetails(body)) {
    return new ApiError({
      status: response.status,
      code: KNOWN_CODES.has(body.code) ? body.code : 'unknown',
      title: body.title,
      detail: typeof body.detail === 'string' ? body.detail : '',
      requestId: typeof body.requestId === 'string' ? body.requestId : null,
      errors: Array.isArray(body.errors) ? body.errors : undefined,
      existingDismissalId:
        typeof body.existingDismissalId === 'string' ? body.existingDismissalId : undefined,
      retryAfter,
    });
  }
  // Not problem+json (a proxy page, an empty body): keep the status, mark the code unknown.
  return new ApiError({
    status: response.status,
    code: response.status === 401 ? 'unauthenticated' : 'unknown',
    title: response.statusText || 'Request failed',
    detail: '',
    requestId: response.headers.get('X-Request-Id'),
    retryAfter,
  });
}

export function networkError(cause: unknown): ApiError {
  const err = new ApiError({
    status: 0,
    code: 'network_error',
    title: 'Network error',
    detail: 'AHAL could not reach the server. Check your connection and try again.',
    timedOut: cause instanceof DOMException && cause.name === 'TimeoutError',
  });
  (err as { cause?: unknown }).cause = cause;
  return err;
}

export const isApiError = (e: unknown): e is ApiError => e instanceof ApiError;

/** 403/404: what was loaded before may no longer be shown. */
export const isAccessLost = (e: unknown): boolean =>
  isApiError(e) && (e.code === 'not_found' || e.code === 'forbidden');

/** Generic copy for errors whose server text is not shown (5xx, network). */
export const GENERIC_ERROR_TEXT =
  'Something went wrong on our side. Try again in a moment.';

/** `GENERIC_ERROR_TEXT`, with the time to wait when the API sent a long one. */
export function genericErrorText(error: ApiError | null): string {
  if (!error?.isLongWait) return GENERIC_ERROR_TEXT;
  const minutes = Math.ceil((error.retryAfter ?? 0) / 60);
  return `Something went wrong on our side. Try again in about ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}.`;
}

/**
 * Toast copy for errors shown as toasts (spec §10). Returns null for codes handled elsewhere.
 * `retrying` is true only where the caller really retries (queries); mutations are never retried.
 */
export function toastMessageFor(error: ApiError, { retrying = false }: { retrying?: boolean } = {}): string | null {
  switch (error.code) {
    case 'rate_limited':
      if (retrying) {
        return error.retryAfter !== null
          ? `Too many requests. Retrying in ${error.retryAfter}s`
          : 'Too many requests. Retrying shortly';
      }
      return error.retryAfter !== null
        ? `Too many requests. Try again in ${error.retryAfter}s`
        : 'Too many requests. Try again in a moment.';
    case 'undo_window_expired':
      return 'Undo window has passed';
    case 'csrf_failed':
      return 'Your session changed. Reload the page.';
    case 'forbidden':
      return error.detail || "You don't have permission to do that.";
    default:
      return null;
  }
}
