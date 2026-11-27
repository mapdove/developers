// The hosted MapDove MCP server (`<api>/mcp`, Streamable HTTP), reached with an API key.
//
// This package is a thin local (stdio or HTTP) front for it: tools, their schemas and results all come from the hosted server, so
// the local tool list can never drift from it (docs/API.md "Remote MCP server").
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport, StreamableHTTPError } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {
  CallToolResultSchema,
  McpError,
  ListToolsResultSchema,
  type CallToolRequest,
  type CallToolResult,
  type ListToolsRequest,
  type ListToolsResult,
} from '@modelcontextprotocol/sdk/types.js';
import type { Config } from './config.ts';

export const VERSION = '0.3.0';

export interface UpstreamOptions {
  config: Config;
  /** A fetch implementation (tests). Defaults to the global fetch. */
  fetch?: typeof fetch;
  /** Per-request timeout in ms. Analyses of national markets can take several seconds. Default 120 000. */
  timeoutMs?: number;
}

/** An error from the hosted server, with its HTTP status when there was one. */
export class UpstreamError extends Error {
  readonly status: number | undefined;
  readonly code: string | undefined;
  /**
   * The hosted server refused the request's session (`404` with the JSON-RPC error "Session not found", the
   * Streamable HTTP spec's signal to initialize again). It answers that from the session check, before any method
   * runs, so the request can be sent again on a new session.
   */
  readonly sessionExpired: boolean;
  constructor(message: string, status?: number, code?: string, sessionExpired = false) {
    super(message);
    this.name = 'UpstreamError';
    this.status = status;
    this.code = code;
    this.sessionExpired = sessionExpired;
  }
}

export class Upstream {
  private readonly opts: UpstreamOptions;
  private client: Promise<Client> | undefined;

  constructor(opts: UpstreamOptions) {
    this.opts = opts;
  }

  /** Connects (once; again after a failure or an expired session). */
  connect(): Promise<Client> {
    if (!this.client) {
      const c = this.open();
      this.client = c;
      c.catch(() => {
        if (this.client === c) this.client = undefined;
      });
    }
    return this.client;
  }

  /** The hosted server's instructions (after a successful connect). */
  async instructions(): Promise<string | undefined> {
    return (await this.connect()).getInstructions();
  }

  listTools(params?: ListToolsRequest['params'], signal?: AbortSignal): Promise<ListToolsResult> {
    return this.call((c) => c.request({ method: 'tools/list', params }, ListToolsResultSchema, this.reqOpts(signal)));
  }

  /**
   * Forwards a tool call. Results pass through unchanged (no output-schema check here: the hosted server owns the
   * schemas). Like every POST that can run a metered analysis it is never retried after it may have run; the one
   * exception is an expired session (`sessionExpired`), which the hosted server answers before dispatching anything.
   * `signal` (the local client cancelling) stops waiting for the answer: the SDK sends `notifications/cancelled`,
   * but the hosted server ignores it, so the call still runs there and an analysis is still counted.
   */
  callTool(params: CallToolRequest['params'], signal?: AbortSignal): Promise<CallToolResult> {
    return this.call(
      (c) => c.request({ method: 'tools/call', params }, CallToolResultSchema, this.reqOpts(signal)) as Promise<CallToolResult>,
    );
  }

  async close(): Promise<void> {
    const c = this.client;
    this.client = undefined;
    if (c) await (await c.catch(() => undefined))?.close();
  }

  private reqOpts(signal?: AbortSignal) {
    return { timeout: this.opts.timeoutMs ?? 120_000, ...(signal ? { signal } : {}) };
  }

  private async open(): Promise<Client> {
    const { config } = this.opts;
    const transport = new StreamableHTTPClientTransport(config.mcpUrl, {
      requestInit: { headers: { authorization: `Bearer ${config.apiKey}`, 'user-agent': `mapdove-mcp/${VERSION}` } },
      ...(this.opts.fetch ? { fetch: this.opts.fetch } : {}),
    });
    const client = new Client({ name: 'mapdove-mcp', version: VERSION });
    try {
      await client.connect(transport, { timeout: 15_000 });
    } catch (e) {
      await client.close().catch(() => undefined);
      throw toUpstreamError(e, config.mcpUrl);
    }
    return client;
  }

  /**
   * Runs `fn` on a connected client. An expired session (hosted sessions last a day) is opened again and the request
   * sent once more: the hosted server refuses an unknown or expired `Mcp-Session-Id` in its session check, before
   * dispatching the method (apps/api/src/routes/mcp.rs), so nothing ran. Any other failure, including any other 404,
   * is final.
   */
  private async call<T>(fn: (c: Client) => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      const used = this.connect();
      const client = await used;
      try {
        return await fn(client);
      } catch (e) {
        const err = toUpstreamError(e, this.opts.config.mcpUrl);
        if (err.sessionExpired && attempt === 0) {
          // Forget only the connection this request used (a concurrent call may already have opened a new one), and
          // don't close it: other calls may still be waiting on it, and they get their own 404 and retry. The hosted
          // server keeps no stream open, so there is nothing to release.
          if (this.client === used) this.client = undefined;
          continue;
        }
        throw err;
      }
    }
  }
}

/** A readable error: the API's own `{ error: { code, message } }` (or JSON-RPC error) when the body has one. */
export function toUpstreamError(e: unknown, url?: URL): UpstreamError {
  if (e instanceof UpstreamError) return e;
  if (isNetworkError(e)) return new UpstreamError(`Can't reach MapDove${url ? ` at ${url}` : ''}: ${networkReason(e)}`);
  if (e instanceof StreamableHTTPError) {
    const status = e.code;
    const { message, code, rpcCode } = parseBody(e.message);
    const sessionExpired = status === 404 && rpcCode !== undefined && /session/i.test(message);
    return new UpstreamError(explain(status, code, message), status, code, sessionExpired);
  }
  if (e instanceof McpError) return new UpstreamError(e.message);
  // Anything else is a bug here, not MapDove's answer.
  return new UpstreamError(`mapdove-mcp internal error: ${e instanceof Error ? e.message : String(e)}`);
}

/** undici's fetch rejects with `TypeError('fetch failed')` and the socket or DNS error as `cause`. */
function isNetworkError(e: unknown): e is TypeError {
  return e instanceof TypeError && (e.message === 'fetch failed' || (e as { cause?: unknown }).cause instanceof Error);
}

function networkReason(e: TypeError): string {
  const cause = (e as { cause?: { code?: string; message?: string } }).cause;
  if (!cause) return e.message;
  const code = cause.code && !String(cause.message ?? '').includes(cause.code) ? `${cause.code} ` : '';
  return `${e.message} (${code}${cause.message ?? ''})`.replace(' ()', '');
}

function parseBody(raw: string): { message: string; code?: string; rpcCode?: number } {
  const i = raw.indexOf('{');
  if (i >= 0) {
    try {
      const body = JSON.parse(raw.slice(i));
      const err = body?.error;
      if (err && typeof err === 'object') {
        const code = typeof err.data?.code === 'string' ? err.data.code : typeof err.code === 'string' ? err.code : undefined;
        const rpcCode = body.jsonrpc === '2.0' && typeof err.code === 'number' ? err.code : undefined;
        if (typeof err.message === 'string') return { message: err.message, code, rpcCode };
      }
    } catch {
      // not JSON: keep the text
    }
  }
  return { message: raw.replace(/^Streamable HTTP error: /, '') };
}

function explain(status: number | undefined, code: string | undefined, message: string): string {
  const hint =
    status === 401
      ? ' Check MAPDOVE_API_KEY (Settings → API keys in MapDove).'
      : status === 402
        ? ' API keys need a plan with API access; the hosted server also works with OAuth sign-in on every plan.'
        : status === 403 && code === 'forbidden'
          ? ' AI connectors may be turned off for this workspace.'
          : '';
  return `MapDove ${status ?? ''}${code ? ` ${code}` : ''}: ${message}${hint}`.replace(/\s+:/, ':');
}
