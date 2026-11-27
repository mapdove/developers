// The local Streamable HTTP server (`mapdove-mcp --http`): the same proxy as the stdio mode, served at
// `http://127.0.0.1:<port>/mcp` for MCP clients that connect to a URL. It holds the API key, so it is locked to this
// machine: it binds to loopback, accepts only loopback `Host` headers on its own port (DNS rebinding), refuses
// browser origins other than localhost, and can require a bearer token of its own (`--token`).
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server as HttpServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js';
import { createProxy, type ProxyOptions } from './proxy.ts';
import type { Upstream } from './upstream.ts';

export const DEFAULT_PORT = 3333;
export const DEFAULT_HOST = '127.0.0.1';
export const MCP_PATH = '/mcp';
/** Hostnames a loopback server answers to (the `Host` header, without the port). */
export const LOOPBACK_HOSTS = ['localhost', '127.0.0.1', '[::1]'];
/** Largest request body accepted (a tools/call's arguments are a few KB). */
const MAX_BODY = 1024 * 1024;
/** Sessions not used for this long are closed (clients open a new one: the transport answers 404). */
const SESSION_IDLE_MS = 60 * 60 * 1000;
const MAX_SESSIONS = 100;

export interface HttpOptions {
  upstream: Upstream;
  host?: string;
  port?: number;
  /** When set, every request must carry `Authorization: Bearer <token>`. */
  token?: string;
  /** Extra `Host` names accepted (only with a non-loopback bind, `--allow-remote`). */
  allowedHosts?: string[];
  proxy?: ProxyOptions;
  /** Where messages go (stderr in the CLI). Never given the API key or the token. */
  log?: (line: string) => void;
}

export interface LocalHttpServer {
  /** `http://<host>:<port>/mcp` as bound (the real port when 0 was asked for). */
  url: string;
  port: number;
  http: HttpServer;
  sessions(): number;
  close(): Promise<void>;
}

/** Loopback addresses and names: `localhost`, `*.localhost`, `127.x.x.x`, `::1`. */
export function isLoopbackHost(host: string): boolean {
  const h = host.replace(/^\[|\]$/g, '').toLowerCase();
  return h === 'localhost' || h.endsWith('.localhost') || /^127\.\d+\.\d+\.\d+$/.test(h) || h === '::1';
}

/** A hostname as `new URL()` writes it (lowercase, IPv6 bracketed and compressed), or undefined if it isn't one. */
export function normalizeHost(host: string): string | undefined {
  const h = host.trim();
  const bracketed = h.includes(':') && !h.startsWith('[') ? `[${h}]` : h;
  try {
    const url = new URL(`http://${bracketed}`);
    return url.port || url.pathname !== '/' || url.username ? undefined : url.hostname;
  } catch {
    return undefined;
  }
}

/** `0.0.0.0` / `::`: every interface. */
export function isWildcardHost(host: string): boolean {
  const n = normalizeHost(host);
  return n === '0.0.0.0' || n === '[::]';
}

/** `true` when `Host` names this server: an allowed hostname and exactly our port. */
export function hostAllowed(hostHeader: string | undefined, port: number, allowed: string[]): boolean {
  if (!hostHeader) return false;
  let url: URL;
  try {
    url = new URL(`http://${hostHeader}`);
  } catch {
    return false;
  }
  if (url.username || url.password || url.pathname !== '/' || url.search) return false;
  return allowed.includes(url.hostname.toLowerCase()) && (url.port || '80') === String(port);
}

/**
 * `true` for requests without an `Origin` (MCP clients that aren't browsers) and for browser pages served from this
 * machine (`http(s)://localhost:*`, `127.x`, `[::1]`). Any other site (or the opaque `null` origin) is refused, so a
 * web page can't drive the server, even through a rebound DNS name.
 */
export function originAllowed(origin: string | undefined): boolean {
  if (origin === undefined) return true;
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  return (url.protocol === 'http:' || url.protocol === 'https:') && isLoopbackHost(url.hostname);
}

function digest(s: string): Buffer {
  return createHash('sha256').update(s).digest();
}

/** Constant-time check of `Authorization: Bearer <token>`. */
export function tokenMatches(header: string | undefined, expected: Buffer): boolean {
  const m = /^Bearer\s+(.+)$/i.exec(header ?? '');
  return !!m && timingSafeEqual(digest(m[1]!.trim()), expected);
}

function rpcError(res: ServerResponse, status: number, message: string, headers: Record<string, string> = {}) {
  if (res.headersSent) return;
  res.writeHead(status, { 'content-type': 'application/json', ...headers });
  res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32000, message }, id: null }));
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY) throw Object.assign(new Error('Request body too large'), { status: 413 });
    chunks.push(chunk as Buffer);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw Object.assign(new Error('Parse error: the body is not JSON'), { status: 400 });
  }
}

const CORS_HEADERS = {
  'access-control-allow-methods': 'GET, POST, DELETE, OPTIONS',
  'access-control-allow-headers': 'authorization, content-type, accept, mcp-session-id, mcp-protocol-version, last-event-id',
  'access-control-expose-headers': 'mcp-session-id, mcp-protocol-version, www-authenticate',
  'access-control-max-age': '600',
};

/**
 * Starts the server. Sessions are stateful, as the SDK recommends for a server that sends notifications: each
 * `initialize` gets its own transport and proxy, found again by its `Mcp-Session-Id`. All of them share one
 * `Upstream` (one hosted session).
 */
export async function startHttpServer(opts: HttpOptions): Promise<LocalHttpServer> {
  const host = opts.host ?? DEFAULT_HOST;
  const log = opts.log ?? (() => undefined);
  const expected = opts.token ? digest(opts.token) : undefined;
  const sessions = new Map<string, { transport: StreamableHTTPServerTransport; seen: number }>();
  let port = opts.port ?? DEFAULT_PORT;

  // Loopback names, the bound address itself (127.0.0.2, foo.localhost, a LAN address with --allow-remote) and any
  // --allowed-host, all as `new URL()` writes hostnames.
  const allowed = [...LOOPBACK_HOSTS];
  const bound = normalizeHost(host);
  if (bound && !isWildcardHost(host)) allowed.push(bound);
  for (const h of opts.allowedHosts ?? []) {
    const n = normalizeHost(h);
    if (!n) throw new Error(`not a host name: ${h}`);
    allowed.push(n);
  }

  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    // 1. DNS rebinding: the Host must be one of ours, on our port.
    if (!hostAllowed(req.headers.host, port, allowed)) return rpcError(res, 403, 'Forbidden: Host not allowed');
    // 2. Browsers: only pages served from this machine.
    const origin = req.headers.origin;
    if (!originAllowed(origin)) return rpcError(res, 403, 'Forbidden: Origin not allowed');
    const cors: Record<string, string> = origin ? { 'access-control-allow-origin': origin, vary: 'Origin', ...CORS_HEADERS } : {};
    for (const [k, v] of Object.entries(cors)) res.setHeader(k, v);
    const path = new URL(req.url ?? '/', 'http://localhost').pathname;
    if (path !== MCP_PATH) return rpcError(res, 404, `Not found: MCP is served at ${MCP_PATH}`);
    if (req.method === 'OPTIONS') {
      res.writeHead(204).end();
      return;
    }
    // 3. The local token, when one is set.
    if (expected && !tokenMatches(req.headers.authorization, expected)) {
      return rpcError(res, 401, 'Unauthorized: send Authorization: Bearer <MAPDOVE_LOCAL_TOKEN>', { 'www-authenticate': 'Bearer realm="mapdove-mcp"' });
    }

    const sid = req.headers['mcp-session-id'];
    const sessionId = Array.isArray(sid) ? sid[0] : sid;
    if (req.method === 'POST') {
      const body = await readJson(req);
      if (sessionId) {
        const s = sessions.get(sessionId);
        if (!s) return rpcError(res, 404, 'Session not found; initialize again');
        s.seen = Date.now();
        return s.transport.handleRequest(req, res, body);
      }
      if (!isInitializeRequest(body)) return rpcError(res, 400, 'Bad Request: no Mcp-Session-Id (send initialize first)');
      if (sessions.size >= MAX_SESSIONS) return rpcError(res, 503, 'Too many open sessions');
      const transport: StreamableHTTPServerTransport = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => randomUUID(),
        onsessioninitialized: (id) => {
          sessions.set(id, { transport, seen: Date.now() });
        },
        onsessionclosed: (id) => {
          sessions.delete(id);
        },
      });
      transport.onclose = () => {
        if (transport.sessionId) sessions.delete(transport.sessionId);
      };
      const server = createProxy(opts.upstream, opts.proxy);
      await server.connect(transport);
      return transport.handleRequest(req, res, body);
    }
    if (req.method === 'GET' || req.method === 'DELETE') {
      const s = sessionId ? sessions.get(sessionId) : undefined;
      if (!sessionId) return rpcError(res, 400, 'Bad Request: no Mcp-Session-Id');
      if (!s) return rpcError(res, 404, 'Session not found; initialize again');
      s.seen = Date.now();
      return s.transport.handleRequest(req, res);
    }
    return rpcError(res, 405, 'Method not allowed', { allow: 'GET, POST, DELETE, OPTIONS' });
  };

  const http = createServer((req, res) => {
    handle(req, res).catch((e: { status?: number; message?: string }) => {
      if (e?.status) return rpcError(res, e.status, e.message ?? 'Bad Request');
      log(`mapdove-mcp: request failed: ${e?.message ?? String(e)}`);
      rpcError(res, 500, 'Internal error');
    });
  });
  // Long tool calls (national analyses) answer after a while: don't cut them off.
  http.requestTimeout = 0;
  http.headersTimeout = 30_000;

  await new Promise<void>((resolve, reject) => {
    http.once('error', reject);
    http.listen(port, host, () => {
      http.off('error', reject);
      resolve();
    });
  });
  port = (http.address() as AddressInfo).port;

  const sweep = setInterval(() => {
    const cutoff = Date.now() - SESSION_IDLE_MS;
    for (const [id, s] of sessions) {
      if (s.seen < cutoff) {
        sessions.delete(id);
        s.transport.close().catch(() => undefined);
      }
    }
  }, 5 * 60 * 1000);
  sweep.unref();

  const shown = bound ?? host;
  return {
    url: `http://${shown}:${port}${MCP_PATH}`,
    port,
    http,
    sessions: () => sessions.size,
    async close() {
      clearInterval(sweep);
      const open = [...sessions.values()];
      sessions.clear();
      await Promise.all(open.map((s) => s.transport.close().catch(() => undefined)));
      const closed = new Promise<void>((resolve) => http.close(() => resolve()));
      // Don't wait for keep-alive sockets or a slow upstream answer.
      http.closeAllConnections?.();
      await closed;
    },
  };
}
