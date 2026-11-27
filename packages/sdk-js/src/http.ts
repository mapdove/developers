import { errorFor, MapDoveError, parseRetryAfter } from './errors.ts';

export const DEFAULT_BASE_URL = 'https://api.mapdove.com';
export const SDK_VERSION = '0.1.0';

export interface ClientOptions {
  /** An organization API key (`ms_live_…`), from Settings → API keys. */
  apiKey: string;
  /** Defaults to https://api.mapdove.com (a self-hosted install: its own origin). */
  baseUrl?: string;
  /** Retries of idempotent requests (GET, PUT, DELETE) on 429, 5xx and network errors. Default 3. */
  maxRetries?: number;
  /** Per-attempt timeout in milliseconds. Default 60 000 (some analyses of national markets take seconds). */
  timeoutMs?: number;
  /** A fetch implementation (tests, proxies). Defaults to the global fetch (Node 18+, browsers, Deno, Bun). */
  fetch?: typeof fetch;
  /** Extra headers sent with every request. */
  headers?: Record<string, string>;
}

export type Query = Record<string, string | number | boolean | readonly (string | number)[] | null | undefined>;

export interface RequestOptions {
  query?: Query;
  body?: unknown;
  signal?: AbortSignal;
  /** Return the raw Response (downloads) instead of parsed JSON. */
  raw?: boolean;
  /** Send no API key (a signed export link authorizes itself). */
  noAuth?: boolean;
  /** This request's timeout in milliseconds, instead of the client's `timeoutMs`. */
  timeoutMs?: number;
}

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
const IDEMPOTENT: ReadonlySet<Method> = new Set(['GET', 'PUT', 'DELETE']);
const RETRY_STATUS: ReadonlySet<number> = new Set([429, 500, 502, 503, 504]);

/** Backoff before retry `attempt` (0-based): Retry-After when given, else 0.5 s × 2^attempt with jitter, max 30 s. */
export function backoffMs(attempt: number, retryAfterSec?: number, random = Math.random): number {
  if (retryAfterSec !== undefined) return Math.min(retryAfterSec * 1000, 60_000);
  const base = Math.min(500 * 2 ** attempt, 30_000);
  return Math.round(base / 2 + random() * (base / 2));
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => { clearTimeout(t); reject(signal.reason); }, { once: true });
  });

/** Aborts when either signal does (AbortSignal.any is Node 20.3+; this works on Node 18). */
function anySignal(a: AbortSignal, b: AbortSignal): AbortSignal {
  const any = (AbortSignal as unknown as { any?: (s: AbortSignal[]) => AbortSignal }).any;
  if (any) return any([a, b]);
  const c = new AbortController();
  for (const s of [a, b]) {
    if (s.aborted) { c.abort(s.reason); break; }
    s.addEventListener('abort', () => c.abort(s.reason), { once: true });
  }
  return c.signal;
}

export function buildUrl(base: string, path: string, query?: Query): URL {
  const url = new URL(base.replace(/\/+$/, '') + '/api/v1' + path);
  for (const [k, v] of Object.entries(query ?? {})) {
    if (v === undefined || v === null || v === '') continue;
    url.searchParams.set(k, Array.isArray(v) ? v.join(',') : String(v));
  }
  return url;
}

export class Http {
  private readonly opts: Required<Omit<ClientOptions, 'fetch' | 'headers'>> & Pick<ClientOptions, 'headers'>;
  private readonly f: typeof fetch;
  /** Waits between retries; replaceable in tests. */
  sleep: (ms: number, signal?: AbortSignal) => Promise<void> = sleep;

  constructor(options: ClientOptions) {
    if (!options?.apiKey) throw new TypeError('MapDove: apiKey is required (Settings → API keys)');
    this.opts = {
      apiKey: options.apiKey,
      baseUrl: options.baseUrl ?? DEFAULT_BASE_URL,
      maxRetries: options.maxRetries ?? 3,
      timeoutMs: options.timeoutMs ?? 60_000,
      headers: options.headers,
    };
    const f = options.fetch ?? globalThis.fetch;
    if (!f) throw new TypeError('MapDove: no fetch available; pass options.fetch (Node 18+ has one built in)');
    this.f = f.bind(globalThis);
  }

  async request<T>(method: Method, path: string, o: RequestOptions = {}): Promise<T> {
    const url = buildUrl(this.opts.baseUrl, path, o.query);
    const headers: Record<string, string> = {
      ...this.opts.headers,
      ...(o.noAuth ? {} : { authorization: `Bearer ${this.opts.apiKey}` }),
      accept: o.raw ? '*/*' : 'application/json',
    };
    if (o.body !== undefined) headers['content-type'] = 'application/json';
    const retries = IDEMPOTENT.has(method) ? this.opts.maxRetries : 0;
    for (let attempt = 0; ; attempt++) {
      // The timeout covers getting the response (and reading a JSON body), not streaming a download: a national
      // market's CSV can take longer than any sensible request timeout.
      const timer = new AbortController();
      const timeoutMs = o.timeoutMs ?? this.opts.timeoutMs;
      const t = setTimeout(() => timer.abort(new Error(`timed out after ${timeoutMs} ms`)), timeoutMs);
      const signal = o.signal ? anySignal(o.signal, timer.signal) : timer.signal;
      let res: Response;
      try {
        res = await this.f(url, { method, headers, body: o.body === undefined ? undefined : JSON.stringify(o.body), signal });
      } catch (e) {
        clearTimeout(t);
        if (o.signal?.aborted) throw e;
        const timedOut = timer.signal.aborted;
        if (attempt < retries) { await this.sleep(backoffMs(attempt), o.signal); continue; }
        throw new MapDoveError(0, timedOut ? 'timeout' : 'network_error', timedOut ? `timed out after ${timeoutMs} ms` : String(e));
      }
      if (res.ok) {
        if (o.raw) { clearTimeout(t); return res as T; }
        try {
          if (res.status === 204) return undefined as T;
          const text = await res.text();
          return (text ? JSON.parse(text) : undefined) as T;
        } finally {
          clearTimeout(t);
        }
      }
      clearTimeout(t);
      const retryAfter = parseRetryAfter(res.headers.get('retry-after'));
      if (attempt < retries && RETRY_STATUS.has(res.status)) {
        await res.body?.cancel().catch(() => undefined);
        await this.sleep(backoffMs(attempt, retryAfter), o.signal);
        continue;
      }
      const text = await res.text().catch(() => '');
      let body: unknown;
      try { body = text ? JSON.parse(text) : undefined; } catch { body = undefined; }
      throw errorFor(res.status, body, res.headers.get('x-request-id') ?? undefined, retryAfter);
    }
  }
}
