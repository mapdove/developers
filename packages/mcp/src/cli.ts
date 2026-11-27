// Command-line options of `mapdove-mcp`. Without `--http` it speaks MCP over stdio, as before.
import { DEFAULT_HOST, DEFAULT_PORT, isLoopbackHost, isWildcardHost, normalizeHost } from './http.ts';

export interface CliOptions {
  mode: 'stdio' | 'http' | 'help' | 'version';
  host: string;
  port: number;
  /** The local bearer token (`--token` or `MAPDOVE_LOCAL_TOKEN`). */
  token?: string;
  allowRemote: boolean;
  allowedHosts: string[];
  /** Printed at start-up (to stderr). */
  warnings: string[];
}

export class UsageError extends Error {}

export const USAGE = `Usage: mapdove-mcp [--http [--port 3333] [--host 127.0.0.1] [--token <t>]]

  (no options)        MCP over stdio, for clients that start a local process
  --http              MCP over Streamable HTTP at http://127.0.0.1:3333/mcp
  --port <n>          port for --http (default 3333; 0 picks a free one)
  --host <addr>       address to bind (default 127.0.0.1). Anything that isn't loopback needs --allow-remote
  --token <t>         require "Authorization: Bearer <t>" on every request (or set MAPDOVE_LOCAL_TOKEN)
  --allow-remote      allow a non-loopback --host (needs a token: the server uses your API key)
  --allowed-host <h>  with --allow-remote: another Host name to accept, without a port (repeatable; required
                      for 0.0.0.0 / ::, e.g. the machine's LAN address or name)
  --help, --version

Environment: MAPDOVE_API_KEY (required), MAPDOVE_API_URL (default https://api.mapdove.com), MAPDOVE_LOCAL_TOKEN.`;

export function parseArgs(argv: string[], env: Record<string, string | undefined> = process.env): CliOptions {
  const o: CliOptions = { mode: 'stdio', host: DEFAULT_HOST, port: DEFAULT_PORT, allowRemote: false, allowedHosts: [], warnings: [] };
  let hostGiven = false;
  let portGiven = false;
  let tokenFromArgs = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    const eq = arg.indexOf('=');
    const name = arg.startsWith('--') && eq > 0 ? arg.slice(0, eq) : arg;
    const value = () => {
      if (eq > 0 && arg.startsWith('--')) return arg.slice(eq + 1);
      const v = argv[++i];
      if (v === undefined || v.startsWith('--')) throw new UsageError(`${name} needs a value`);
      return v;
    };
    switch (name) {
      case '--http':
        o.mode = 'http';
        break;
      case '--stdio':
        o.mode = 'stdio';
        break;
      case '--port': {
        const v = value();
        const n = Number(v);
        if (!/^\d+$/.test(v) || n > 65535) throw new UsageError(`--port must be a number from 0 to 65535, got ${v}`);
        o.port = n;
        portGiven = true;
        break;
      }
      case '--host':
        o.host = value().trim();
        if (!o.host) throw new UsageError('--host needs a value');
        hostGiven = true;
        break;
      case '--token':
        o.token = value().trim();
        tokenFromArgs = true;
        break;
      case '--allow-remote':
        o.allowRemote = true;
        break;
      case '--allowed-host': {
        const v = value();
        const n = normalizeHost(v);
        if (!n) throw new UsageError(`--allowed-host takes a host name or address without a port, got ${v}`);
        o.allowedHosts.push(n);
        break;
      }
      case '--help':
      case '-h':
        return { ...o, mode: 'help' };
      case '--version':
      case '-v':
        return { ...o, mode: 'version' };
      default:
        throw new UsageError(`unknown option ${arg}`);
    }
  }
  if (o.mode !== 'http') {
    if (hostGiven || portGiven || o.allowRemote || o.allowedHosts.length || tokenFromArgs) {
      throw new UsageError('--host, --port, --token, --allow-remote and --allowed-host only apply with --http');
    }
    return o;
  }
  if (!tokenFromArgs) {
    const t = (env.MAPDOVE_LOCAL_TOKEN ?? '').trim();
    if (t) o.token = t;
  }
  if (o.token !== undefined && o.token.trim().length < 16) throw new UsageError('the local token must be at least 16 characters');
  if (!normalizeHost(o.host)) throw new UsageError(`--host is not a host name or address: ${o.host}`);
  if (!isLoopbackHost(o.host)) {
    if (!o.allowRemote) {
      throw new UsageError(
        `refusing to listen on ${o.host}: it isn't a loopback address, and this server sends your MapDove API key upstream for whoever reaches it. Use the default 127.0.0.1, or pass --allow-remote (with a token) if you really mean it.`,
      );
    }
    if (!o.token) throw new UsageError('--allow-remote needs a token (--token or MAPDOVE_LOCAL_TOKEN): without one anyone who can reach the port uses your API key');
    if (isWildcardHost(o.host) && !o.allowedHosts.length) {
      throw new UsageError(`--host ${o.host} listens on every interface: list the names clients will use with --allowed-host (e.g. the machine's LAN address), or every remote request is refused (Host check)`);
    }
    o.warnings.push(
      `WARNING: --allow-remote: listening on ${o.host}, reachable from other machines. Anyone with the token can use your MapDove API key (and its analyses). Traffic is plain HTTP: put it behind TLS or keep it on a trusted network.`,
    );
  } else if (o.allowedHosts.length) {
    throw new UsageError('--allowed-host only applies with a non-loopback --host (and --allow-remote)');
  }
  if (tokenFromArgs) o.warnings.push('the token was given on the command line, where other local users can see it in the process list: MAPDOVE_LOCAL_TOKEN is safer.');
  return o;
}
