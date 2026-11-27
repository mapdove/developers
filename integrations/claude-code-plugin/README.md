# MapDove plugin for Claude Code

Connects Claude Code to MapDove's hosted MCP server (`https://api.mapdove.com/mcp`) and adds three skills:

| Skill | What it does | Plan usage |
|---|---|---|
| `/mapdove:site-check` | One site (a place, or coordinates you give) for one concept: MapDove's verdict, confidence and benchmarked checklist | one analysis |
| `/mapdove:market-brief` | A one-page brief of a market (optionally one category): modeled visits, trend, leaders, brand share, history | no analyses |
| `/mapdove:compare-sites` | 2 to 5 candidate sites side by side: suitability score, Huff forecast, catchment population | one analysis (more only if you ask for site checks) |

Claude also picks the skills up on its own when a question fits them, and every MapDove tool (31: the in-app
assistant's 29 plus `search` and `fetch`) stays available in normal chat.

Visit figures are **modeled estimates**, not measurements. The site check's `nearby_visits` is the sum of modeled
visits to the places near the site (one person visiting several places counts more than once), not a count of people.
MapDove has no zoning, ownership, parcel price or lease data: the skills list those as things to verify locally.

## Install

The marketplace file is `.claude-plugin/marketplace.json` at the root of the repository that holds this folder.

```text
/plugin marketplace add mapdove/developers
/plugin install mapdove@mapdove
```

On Claude Code 2.1.275 or later, one line does both: `/plugin install mapdove --marketplace mapdove/developers`.

Then run `/mcp`, pick `plugin:mapdove:mapdove` and sign in to MapDove in the browser window that opens (OAuth; every
plan, Free included). Tool calls then count like using the app: site analyses use your workspace's monthly analyses.

The marketplace can also be added from a local clone (`/plugin marketplace add ./path/to/repo`). A private repository
works only for people whose git can already read it (`gh auth login` and `gh auth setup-git`, or SSH keys).

### With an API key instead of OAuth

The plugin's server signs in with OAuth. To use an API key instead (a plan with API access; each tool call counts as
one API call), add a server yourself:

```bash
claude mcp add --transport http mapdove https://api.mapdove.com/mcp --header "Authorization: Bearer $MAPDOVE_API_KEY"
```

The skills call the tools by their MapDove names, so they work with that server too; their `allowed-tools` list only
pre-approves the plugin server's tools (`mcp__plugin_mapdove_mapdove__…`), so Claude asks before each call to the
other one.

## Privacy Policy

The plugin adds no code of its own: Claude Code connects to MapDove's hosted server, which receives your tool calls'
arguments and answers as the signed-in MapDove user. MapDove processes, retains and shares that data as its
[Privacy Policy](https://mapdove.com/legal/privacy) describes; questions go to privacy@mapdove.com.

## Develop

```bash
claude plugin validate .                              # the marketplace (repository root)
claude plugin validate integrations/claude-code-plugin
claude --plugin-dir integrations/claude-code-plugin   # try it without installing
```

Bump `version` in `.claude-plugin/plugin.json` for every release: installed copies update only when it changes.
