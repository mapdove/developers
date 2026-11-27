// @mapdove/langchain: MapDove's core tools for LangChain.js agents. Visit figures are modeled estimates.
import { BaseToolkit, type StructuredToolInterface } from '@langchain/core/tools';
import { MapDove, type ClientOptions } from '@mapdove/sdk';
import { TOOL_NAMES, createMapDoveTools, type MapDoveToolName } from './tools.ts';

export interface MapDoveToolkitOptions extends Partial<ClientOptions> {
  /** A client to share; otherwise one is made from `apiKey` (or the MAPDOVE_API_KEY environment variable). */
  client?: MapDove;
  /** Only these tools (by name). The analyses use the workspace's monthly analyses. */
  include?: readonly MapDoveToolName[];
}

/**
 * MapDove's core tools.
 *
 * ```ts
 * const tools = new MapDoveToolkit().getTools();          // MAPDOVE_API_KEY from the environment
 * const agent = createAgent({ model, tools });
 * ```
 */
export class MapDoveToolkit extends BaseToolkit {
  tools: StructuredToolInterface[];

  constructor(options: MapDoveToolkitOptions = {}) {
    super();
    const { client, include, ...clientOptions } = options;
    let md = client;
    if (!md) {
      const apiKey = clientOptions.apiKey ?? envApiKey();
      if (!apiKey) throw new TypeError('MapDoveToolkit: pass apiKey or client, or set MAPDOVE_API_KEY');
      md = new MapDove({ ...clientOptions, apiKey });
    }
    let tools = createMapDoveTools(md);
    if (include) {
      const unknown = include.filter((n) => !(TOOL_NAMES as readonly string[]).includes(n));
      if (unknown.length) throw new TypeError(`MapDoveToolkit: unknown tools ${unknown.join(', ')}`);
      tools = tools.filter((t) => include.includes(t.name as MapDoveToolName));
    }
    this.tools = tools;
  }
}

export { TOOL_NAMES, SITE_CHECK_NOTE, createMapDoveTools, type MapDoveToolName } from './tools.ts';
export { compact, toText, MODELED_NOTE, MAX_CHARS } from './format.ts';

/** `MAPDOVE_API_KEY` from the environment on Node, Deno and Bun; undefined in a browser. */
function envApiKey(): string | undefined {
  const proc = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process;
  return proc?.env?.MAPDOVE_API_KEY;
}
