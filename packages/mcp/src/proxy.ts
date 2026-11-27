// The local stdio MCP server: every tools/list and tools/call goes to the hosted server unchanged.
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { CallToolRequestSchema, ListToolsRequestSchema, type CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { Upstream, VERSION, toUpstreamError } from './upstream.ts';

/** Used only when the hosted server can't be reached at start-up (its own instructions are used otherwise). */
export const FALLBACK_INSTRUCTIONS =
  'MapDove answers questions about places, brands and markets: modeled foot traffic (visits are modeled estimates, never measurements), trade areas, demographics, workforce and site selection. Start with list_cities / list_categories / list_brands (or search) to turn names into slugs and ids. Tools marked "Uses one analysis" count toward the workspace\'s monthly analyses.';

export interface ProxyOptions {
  /** The hosted server's instructions, when start-up got them. */
  instructions?: string;
  /** After a failed tools/list, how often to try again (ms). Default 30 s. */
  retryMs?: number;
  /** Retries before giving up (a later tools/list starts over). Default 20. */
  maxRetries?: number;
}

export function createProxy(upstream: Upstream, opts: ProxyOptions = {}): Server {
  const server = new Server(
    { name: 'mapdove', title: 'MapDove', version: VERSION, websiteUrl: 'https://mapdove.com' },
    // listChanged: after a failed list (offline, refused key) the client is told once the tools are reachable.
    { capabilities: { tools: { listChanged: true } }, instructions: opts.instructions ?? FALLBACK_INSTRUCTIONS },
  );

  let retry: ReturnType<typeof setTimeout> | undefined;
  const retryLater = (left: number) => {
    if (retry || left <= 0) return;
    retry = setTimeout(async () => {
      retry = undefined;
      try {
        await upstream.listTools();
        await server.sendToolListChanged();
      } catch {
        retryLater(left - 1);
      }
    }, opts.retryMs ?? 30_000);
    retry.unref?.();
  };
  server.onclose = () => {
    if (retry) clearTimeout(retry);
    retry = undefined;
  };

  // A failed list is a protocol error (the client shows it); the proxy keeps trying and announces the tools when the
  // hosted server answers.
  server.setRequestHandler(ListToolsRequestSchema, async (req, extra) => {
    try {
      return await upstream.listTools(req.params, extra.signal);
    } catch (e) {
      retryLater(opts.maxRetries ?? 20);
      throw toUpstreamError(e);
    }
  });
  // A failed call is a tool result the model can read (bad key, plan limit, network), not a protocol error.
  server.setRequestHandler(CallToolRequestSchema, async (req, extra): Promise<CallToolResult> => {
    try {
      return await upstream.callTool(req.params, extra.signal);
    } catch (e) {
      return { content: [{ type: 'text', text: toUpstreamError(e).message }], isError: true };
    }
  });
  return server;
}
