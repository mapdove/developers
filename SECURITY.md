# Security

Please report security problems in these packages, or in MapDove's API and hosted MCP server, privately to
**security@mapdove.com**, not in a public issue. Include what you found, how to reproduce it and the package version.
We'll confirm receipt, keep you posted while we fix it, and credit you if you'd like.

Never post an API key (`ms_live_…`), an OAuth token or a local MCP token in an issue, a pull request or a log you
share. If one leaks, revoke it in MapDove under Settings → API keys (or Settings → Connected apps for OAuth).

The local MCP server (`npx @mapdove/mcp --http`) holds your API key: it binds to `127.0.0.1`, checks `Host` and
`Origin`, and can require a token of its own. See [packages/mcp/README.md](packages/mcp/README.md#local-http-mode---http).
