# Contributing

Issues are welcome: bug reports, questions and feature requests for the SDKs, the MCP server and the agent kits.
Please don't include API keys or other secrets.

The source of truth is mirrored from MapDove's main repository: this repository is updated from it by a script, so
pull requests can't be merged here as they are. If you send one, we'll port the change upstream (with credit) and it
will come back with the next sync.

To try a change locally:

```bash
pnpm install --frozen-lockfile
pnpm -r build
pnpm -r test          # the Python packages create their own .venv on first use (needs network access)
```

Files marked as generated (`packages/mcp/catalog.json`, `packages/mcp/mcpb/manifest.json`,
`packages/sdk-js/src/types.gen.ts`, `integrations/gpt-action/openapi.yaml` and `api-ops.json`) come from MapDove's API
and tool registry: don't edit them by hand.
