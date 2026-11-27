#!/usr/bin/env node
// MapDove MCP server: a local front for the hosted MapDove MCP server, authenticated with an API key.
//   mapdove-mcp            MCP over stdio (stdout is the protocol)
//   mapdove-mcp --http     MCP over Streamable HTTP at http://127.0.0.1:3333/mcp (see `--help`)
// Env: MAPDOVE_API_KEY (required), MAPDOVE_API_URL (default https://api.mapdove.com; the hosted server is <url>/mcp),
// MAPDOVE_LOCAL_TOKEN (--http only). The pre-rebrand names MAPSPOT_API_KEY / MAPSPOT_API_URL are still accepted.
// Logs go to stderr and never contain the API key or the local token.
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { parseArgs, USAGE, UsageError, type CliOptions } from './cli.ts';
import { ConfigError, readConfig } from './config.ts';
import { startHttpServer } from './http.ts';
import { createProxy } from './proxy.ts';
import { Upstream, VERSION } from './upstream.ts';

let cli: CliOptions;
try {
  cli = parseArgs(process.argv.slice(2));
} catch (e) {
  console.error(`mapdove-mcp: ${e instanceof UsageError ? e.message : String(e)}\n\n${USAGE}`);
  process.exit(2);
}
if (cli.mode === 'help') {
  console.log(USAGE);
  process.exit(0);
}
if (cli.mode === 'version') {
  console.log(VERSION);
  process.exit(0);
}

let config;
try {
  config = readConfig();
} catch (e) {
  console.error(e instanceof ConfigError ? e.message : String(e));
  process.exit(1);
}

if (config.warning) console.error(`mapdove-mcp: ${config.warning}`);
for (const w of cli.warnings) console.error(`mapdove-mcp: ${w}`);
const upstream = new Upstream({ config });
// Pass on the hosted server's instructions when they come quickly; never hold up the client's own start-up for long
// (offline, a stalled network). If the connection fails, every call retries it and reports the reason.
const STARTUP_WAIT_MS = 5_000;
let timer: ReturnType<typeof setTimeout> | undefined;
const instructions = await Promise.race([
  upstream.instructions().catch((e: unknown) => {
    console.error(`mapdove-mcp: can't reach ${config.mcpUrl} yet: ${e instanceof Error ? e.message : String(e)}`);
    return undefined;
  }),
  new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), STARTUP_WAIT_MS);
  }),
]);
clearTimeout(timer);

if (cli.mode === 'http') {
  let local;
  try {
    local = await startHttpServer({
      upstream,
      host: cli.host,
      port: cli.port,
      allowedHosts: cli.allowedHosts,
      proxy: { instructions },
      log: (line) => console.error(line),
      ...(cli.token ? { token: cli.token } : {}),
    });
  } catch (e) {
    const code = (e as { code?: string }).code;
    const why = code === 'EADDRINUSE' ? `port ${cli.port} is already in use (pick another with --port)` : e instanceof Error ? e.message : String(e);
    console.error(`mapdove-mcp: can't listen on ${cli.host}:${cli.port}: ${why}`);
    await upstream.close().catch(() => undefined);
    process.exit(1);
  }
  console.error(`mapdove-mcp ${VERSION}: serving MCP at ${local.url} (forwarding to ${config.mcpUrl}${cli.token ? '; local token required' : ''})`);
  const shutdown = async () => {
    await local.close().catch(() => undefined);
    await upstream.close().catch(() => undefined);
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
} else {
  const server = createProxy(upstream, { instructions });
  const shutdown = async () => {
    await upstream.close().catch(() => undefined);
    await server.close().catch(() => undefined);
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  await server.connect(new StdioServerTransport());
}
