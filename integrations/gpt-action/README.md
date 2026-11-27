# MapDove GPT action (OpenAPI)

`openapi.yaml` is a trimmed OpenAPI 3.1 document of MapDove's main read endpoints (11 operations), for a ChatGPT
custom GPT action authenticated with a MapDove API key, or for any tool that imports OpenAPI.

> **Read first: OpenAI is retiring custom GPTs on Dec 11, 2026** (Feb 28, 2027 for some deferred Enterprise and
> FedRAMP workspaces), and GPT custom actions don't carry over to their replacement
> ([OpenAI help: custom GPT retirement](https://help.openai.com/en/articles/20001519-custom-gpt-retirement-and-migration-faq)).
> For ChatGPT, use MapDove's hosted MCP server instead (`https://api.mapdove.com/mcp`, OAuth sign-in on every MapDove
> plan): see the site page [Connect MapDove to AI assistants](https://mapdove.com/docs/connect-ai-assistants). Build this action only for a GPT
> that has to keep running until then, or reuse the schema elsewhere.

| operationId | Endpoint | Notes |
|---|---|---|
| `listCities` | `GET /api/v1/cities` | |
| `listCategories` | `GET /api/v1/categories` | |
| `listBrands` | `GET /api/v1/brands` | |
| `searchPlaces` | `GET /api/v1/places` | |
| `getPlace` | `GET /api/v1/places/{id}` | |
| `marketOverview` | `GET /api/v1/market/{city}/overview` | |
| `rankings` | `GET /api/v1/rankings` | |
| `marketShare` | `GET /api/v1/market/{city}/share` | |
| `siteCheck` | `POST /api/v1/sdss/site-check` | one analysis; ChatGPT asks before each call |
| `huffForecast` | `POST /api/v1/sdss/huff` | one analysis; asks first |
| `catchment` | `POST /api/v1/sdss/catchment` | one analysis; asks first |

The analyses are marked `x-openai-isConsequential: true` (they spend the workspace's monthly analyses), the reads
`false`. Left out on purpose: endpoints whose answers carry large geometry or location lists (trade areas, brand
performance, hexes, exports), which can exceed a GPT action's 100 000-character response limit.

## Keeping it in sync

`scripts/build-openapi.mjs` writes `openapi.yaml`. The API's own OpenAPI list has only paths and summaries, so the
parameters are written in the script, and checked: every operation must exist in that list with API-key security, and
every parameter must be a property of the matching assistant/MCP tool (built from the same handler structs) or a
listed REST-only extra. In the public mirror the checks use the vendored `api-ops.json` and the MCP package's
`catalog.json` (both generated from the API's source in MapDove's main repository). `pnpm --filter
@mapspot/gpt-action test` fails when `openapi.yaml` is stale or a parameter drifted.

```bash
node integrations/gpt-action/scripts/build-openapi.mjs     # regenerate after changing the script or the API
```

## Authentication: API key (OAuth is not possible here)

Use **API Key → Bearer** with a MapDove API key (`ms_live_…`, Settings → API keys; a plan with API access).

OAuth doesn't work for GPT actions with MapDove's authorization server as it stands:

- Its access tokens (`ms_at_…`) are bound to the MCP resource (`https://api.mapdove.com/mcp`) and rejected on
  `/api/v1` with `401`. An action calls `/api/v1`, so every call would fail even after a successful sign-in.
- It requires PKCE (S256) on every authorization request, which GPT actions' OAuth isn't documented to send; and
  clients are created only by dynamic registration (RFC 7591), while the GPT editor takes a fixed client ID and secret
  (one could be registered by hand, but the first point still blocks it).

Supporting OAuth for actions would need API changes (tokens for `/api/v1`, a PKCE-optional confidential-client path).
ChatGPT's MCP support already signs users in with OAuth against the hosted MCP server, so that is the better path.

**The key is the GPT builder's.** Everyone who uses the GPT queries MapDove as the key's workspace: they see that
workspace's plan and spend its API calls and analyses. Share such a GPT only inside your team. Public GPTs with
actions also need a privacy policy URL.

## Create the GPT

1. In ChatGPT, **Explore GPTs → Create → Configure** (only where your plan and workspace still allow creating GPTs).
2. **Name:** MapDove analyst. **Instructions:** paste the block below.
3. **Actions → Create new action**: paste the contents of `openapi.yaml` into **Schema** ("Import from URL" can't
   read it while the repository is private).
4. **Authentication → API Key**, Auth type **Bearer**, paste the API key. Save.
5. **Privacy policy:** `https://mapdove.com/legal/privacy` (required to share the GPT publicly).
6. Test with "List the five busiest coffee places in Austin" and "Run a site check for a café at 30.2672, -97.7431
   in Austin".

### Instructions

```text
You answer questions about places, brands and markets with MapDove's actions.

- Turn names into identifiers first: listCities for the market slug (a market is a market area: the city and nearby
  suburbs), listCategories for the category slug, searchPlaces or rankings for place ids.
- Every visit figure is a modeled estimate, never a measurement. Say "modeled visits". Visits are not people.
- siteCheck, huffForecast and catchment each use one analysis of the user's monthly allowance: run them only when
  asked, once per question.
- siteCheck: report the verdict (proceed/caution/pass) and confidence exactly as returned; never override them.
  nearby_visits is the sum of modeled visits to the places near the site (one person visiting several places counts
  more than once): call it modeled visits to nearby places, never foot traffic or a head count. Zoning, ownership
  history, parcel prices and lease comparables are not covered: never estimate them and never advise leasing versus
  buying.
- Use only coordinates the user typed or that came from MapDove: MapDove has no geocoder. Ask for coordinates when
  the user gives only an address.
- Ask for 10-25 results (limit) rather than the defaults, and quote the period the result covers.
- When you name places, credit "© OpenStreetMap contributors".
- If an action returns 402 plan_limit, explain that the MapDove plan doesn't include it or the monthly allowance is
  used up.
```
