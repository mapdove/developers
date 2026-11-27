// Settings from the environment. The pre-rebrand names MAPSPOT_API_KEY / MAPSPOT_API_URL are still accepted.

export const DEFAULT_API_URL = 'https://api.mapdove.com';

export interface Config {
  apiKey: string;
  /** Set when plain HTTP to another machine was allowed with MAPDOVE_ALLOW_HTTP=1 (printed at start-up). */
  warning?: string;
  /** The API origin (`https://api.mapdove.com`, or a self-hosted install's). */
  apiUrl: string;
  /** The hosted MCP endpoint every request is forwarded to: `<apiUrl>/mcp`. */
  mcpUrl: URL;
}

export class ConfigError extends Error {}

export function readConfig(env: Record<string, string | undefined> = process.env): Config {
  const apiKey = (env.MAPDOVE_API_KEY ?? env.MAPSPOT_API_KEY ?? '').trim();
  if (!apiKey) throw new ConfigError('MAPDOVE_API_KEY is required (create one in MapDove under Settings → API keys).');
  const raw = (env.MAPDOVE_API_URL ?? env.MAPSPOT_API_URL ?? '').trim() || DEFAULT_API_URL;
  let base: URL;
  try {
    base = new URL(raw);
  } catch {
    throw new ConfigError(`MAPDOVE_API_URL is not a URL: ${raw}`);
  }
  if (base.protocol !== 'https:' && base.protocol !== 'http:') throw new ConfigError(`MAPDOVE_API_URL must be an http(s) URL: ${raw}`);
  // The API key travels in every request: plain HTTP is fine to this machine; to another one (a self-hosted install
  // on a LAN or a docker network) it needs an explicit opt-in.
  let warning: string | undefined;
  if (base.protocol === 'http:' && !isLoopback(base.hostname)) {
    if (!/^(1|true|yes)$/i.test((env.MAPDOVE_ALLOW_HTTP ?? '').trim())) {
      throw new ConfigError(
        `MAPDOVE_API_URL uses plain http to ${base.host}, which would send the API key unencrypted. Use https, or set MAPDOVE_ALLOW_HTTP=1 for a trusted network (a self-hosted install).`,
      );
    }
    warning = `MAPDOVE_ALLOW_HTTP=1: sending the API key to ${base.host} over plain http.`;
  }
  // Accept the origin (https://api.mapdove.com) or the MCP endpoint itself (https://api.mapdove.com/mcp).
  const path = base.pathname.replace(/\/+$/, '').replace(/\/mcp$/, '').replace(/\/+$/, '');
  const apiUrl = base.origin + path;
  return { apiKey, apiUrl, mcpUrl: new URL(apiUrl + '/mcp'), ...(warning ? { warning } : {}) };
}

function isLoopback(host: string): boolean {
  return host === 'localhost' || host.endsWith('.localhost') || /^127\.\d+\.\d+\.\d+$/.test(host) || host === '[::1]' || host === '::1';
}
