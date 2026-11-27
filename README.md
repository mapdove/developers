# MapDove for developers

SDKs, the MCP server and AI agent kits for [MapDove](https://mapdove.com): places, brands and markets with modeled
foot traffic, trade areas, demographics, workforce and site selection.

> **Visits are modeled estimates**, never measurements, foot-traffic counts or people. The site check's
> `nearby_visits` is a sum of modeled visits to the places near a site (one person visiting several places counts more
> than once). MapDove has no zoning, ownership, parcel price or lease data.

## Packages

| Folder | Package | What it is | Install |
|---|---|---|---|
| [`packages/mcp`](packages/mcp) | `@mapdove/mcp` (npm) | Local MCP server (stdio, or Streamable HTTP with `--http`) that forwards to MapDove's hosted MCP server with an API key; MCPB bundle for Claude Desktop | `npx -y @mapdove/mcp` |
| [`packages/sdk-js`](packages/sdk-js) | `@mapdove/sdk` (npm) | TypeScript/JavaScript client for the REST API | `npm install @mapdove/sdk` |
| [`packages/sdk-python`](packages/sdk-python) | `mapdove` (PyPI) | Python client (sync and async) | `pip install mapdove` |
| [`integrations/langchain-js`](integrations/langchain-js) | `@mapdove/langchain` (npm) | 9 LangChain.js tools and a toolkit over `@mapdove/sdk` | `npm install @mapdove/langchain @langchain/core` |
| [`integrations/langchain-python`](integrations/langchain-python) | `langchain-mapdove` (PyPI) | 9 LangChain tools and `MapDoveToolkit` over `mapdove` | `pip install langchain-mapdove` |
| [`integrations/openai-agents`](integrations/openai-agents) | `mapdove-openai-agents` (PyPI) | The 9 tools as OpenAI Agents SDK function tools, plus helpers for the hosted MCP server | `pip install mapdove-openai-agents` |
| [`integrations/gpt-action`](integrations/gpt-action) | — | `openapi.yaml` and instructions for a ChatGPT custom GPT action | paste into a GPT |
| [`integrations/claude-code-plugin`](integrations/claude-code-plugin) | Claude Code plugin | The hosted MCP server plus `site-check`, `market-brief` and `compare-sites` skills | `/plugin marketplace add mapdove/developers` then `/plugin install mapdove@mapdove` |

Until a package's first release is on npm or PyPI, its install command above won't resolve yet; the package READMEs
show how to build from this repository.

API keys (`ms_live_…`) come from MapDove under Settings → API keys and need a plan with API access. Each call counts
as one API call; site analyses also use one analysis of the plan's monthly allowance.

## Connecting an AI assistant over MCP

| | Where | Auth |
|---|---|---|
| **Cloud** (recommended) | `https://api.mapdove.com/mcp` (Streamable HTTP) | OAuth sign-in (every plan, Free included) or `Authorization: Bearer ms_live_…` |
| **Local stdio** | `npx -y @mapdove/mcp`, with `MAPDOVE_API_KEY` set | API key |
| **Local HTTP** | `npx -y @mapdove/mcp --http` → `http://127.0.0.1:3333/mcp` | API key; optional local token (`MAPDOVE_LOCAL_TOKEN`) |
| **Self-hosted** | `/mcp` on your own MapDove install's API origin | that install's OAuth or API keys |

```bash
# Claude Code, cloud (sign in with /mcp afterwards)
claude mcp add --transport http mapdove https://api.mapdove.com/mcp

# Any client that starts a local process
MAPDOVE_API_KEY=ms_live_… npx -y @mapdove/mcp

# Any client that takes a URL, with the key kept on your machine
MAPDOVE_API_KEY=ms_live_… npx -y @mapdove/mcp --http      # serves http://127.0.0.1:3333/mcp
```

The local HTTP server binds to loopback only, checks `Host` and `Origin` against DNS rebinding and can require a
bearer token: details in [packages/mcp/README.md](packages/mcp/README.md#local-http-mode---http). Both local modes
forward to the cloud server (or to `MAPDOVE_API_URL`), so tools, results and metering are the same everywhere. More
clients: [Connect MapDove to AI assistants](https://mapdove.com/docs/connect-ai-assistants).

## Develop

```bash
pnpm install --frozen-lockfile
pnpm -r build
pnpm -r test          # the Python packages create their own .venv on first use (needs network access)
```

This repository is mirrored from MapDove's main repository, which stays the source of truth: see
[CONTRIBUTING.md](CONTRIBUTING.md). Security reports: [SECURITY.md](SECURITY.md). Licence: [MIT](LICENSE).
