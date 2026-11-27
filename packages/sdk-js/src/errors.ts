/** Error codes the API returns in `{ error: { code, message } }` (docs/API.md "Errors"). */
export type ErrorCode =
  | 'not_found'
  | 'unauthorized'
  | 'forbidden'
  | 'bad_request'
  | 'conflict'
  | 'plan_limit'
  | 'rate_limited'
  | 'internal'
  | 'totp_required'
  | 'unavailable'
  | 'maintenance'
  | 'upstream'
  | 'link_invalid'
  | 'link_expired'
  | 'http_error'
  | 'network_error'
  | 'timeout';

/** Any failed request. `status` is 0 when the request never got an HTTP response (network error, timeout). */
export class MapDoveError extends Error {
  readonly status: number;
  readonly code: ErrorCode | (string & {});
  /** The `x-request-id` response header, when present: quote it when contacting support. */
  readonly requestId: string | undefined;

  constructor(status: number, code: string, message: string, requestId?: string) {
    super(message);
    this.name = 'MapDoveError';
    this.status = status;
    this.code = code;
    this.requestId = requestId;
  }
}

/** 401 / 403: a missing, revoked or under-privileged API key. */
export class AuthenticationError extends MapDoveError {
  constructor(status: number, code: string, message: string, requestId?: string) {
    super(status, code, message, requestId);
    this.name = 'AuthenticationError';
  }
}

/** 404. */
export class NotFoundError extends MapDoveError {
  constructor(status: number, code: string, message: string, requestId?: string) {
    super(status, code, message, requestId);
    this.name = 'NotFoundError';
  }
}

/**
 * 402 `plan_limit`: the workspace's plan doesn't include this (exports on Free, for example) or a monthly allowance
 * (API calls, analyses) is used up. Not retried: upgrade the plan or wait for the next month.
 */
export class PlanLimitError extends MapDoveError {
  constructor(status: number, code: string, message: string, requestId?: string) {
    super(status, code, message, requestId);
    this.name = 'PlanLimitError';
  }
}

/** 429 `rate_limited`. `retryAfter` is in seconds when the response said so. */
export class RateLimitError extends MapDoveError {
  readonly retryAfter: number | undefined;
  constructor(status: number, code: string, message: string, requestId?: string, retryAfter?: number) {
    super(status, code, message, requestId);
    this.name = 'RateLimitError';
    this.retryAfter = retryAfter;
  }
}

/** Seconds from a Retry-After header (delta-seconds or an HTTP date), or undefined. */
export function parseRetryAfter(value: string | null | undefined, now = Date.now()): number | undefined {
  if (!value) return undefined;
  const n = Number(value);
  if (Number.isFinite(n) && n >= 0) return n;
  const t = Date.parse(value);
  return Number.isNaN(t) ? undefined : Math.max(0, (t - now) / 1000);
}

/** The typed error for an HTTP status and the API's error body. */
export function errorFor(status: number, body: unknown, requestId?: string, retryAfter?: number): MapDoveError {
  const err = (body && typeof body === 'object' && 'error' in body ? (body as { error?: { code?: string; message?: string } }).error : undefined) ?? {};
  const code = err.code ?? 'http_error';
  const message = err.message ?? `HTTP ${status}`;
  if (status === 401 || status === 403) return new AuthenticationError(status, code, message, requestId);
  if (status === 404) return new NotFoundError(status, code, message, requestId);
  if (status === 402 || code === 'plan_limit') return new PlanLimitError(status, code, message, requestId);
  if (status === 429) return new RateLimitError(status, code, message, requestId, retryAfter);
  return new MapDoveError(status, code, message, requestId);
}
