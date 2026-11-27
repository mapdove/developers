# @mapdove/langchain

LangChain.js tools for [MapDove](https://mapdove.com): places, brands and markets with modeled foot traffic, trade
areas, demographics and site selection, over the official [`@mapdove/sdk`](https://www.npmjs.com/package/@mapdove/sdk) client.

Visit figures are **modeled estimates**, not measurements.

```bash
npm install @mapdove/langchain @langchain/core
export MAPDOVE_API_KEY=ms_live_…   # Settings → API keys (a plan with API access)
```

```ts
import { createAgent } from 'langchain';
import { MapDoveToolkit } from '@mapdove/langchain';

const agent = createAgent({ model: 'anthropic:claude-sonnet-5-5', tools: new MapDoveToolkit().getTools() });
await agent.invoke({ messages: [{ role: 'user', content: 'Top 5 gyms in Austin by modeled visits?' }] });
```

## Tools

| Tool | Endpoint | Notes |
|---|---|---|
| `mapdove_list_cities` | `GET /cities` | turn a place name into a market slug |
| `mapdove_list_categories` | `GET /categories` | turn "coffee shop" into a category slug |
| `mapdove_search_places` | `GET /places` | places with modeled visits for a period |
| `mapdove_place_insights` | `GET /places/{id}` | one place's KPIs |
| `mapdove_market_overview` | `GET /market/{city}/overview` | a market's categories, neighborhoods, movers |
| `mapdove_rankings` | `GET /rankings` | top places of a category |
| `mapdove_trade_area` | `GET /places/{id}/trade-area` | the trade area's summary (geometry dropped) |
| `mapdove_huff_forecast` | `POST /sdss/huff` | **uses one analysis** |
| `mapdove_site_check` | `POST /sdss/site-check` | **uses one analysis**; verdict and confidence are MapDove's, reported as returned |

Every call counts as one API call of your plan; the two analyses also use one analysis of the monthly allowance.

- `new MapDoveToolkit({ apiKey, baseUrl })`, or `new MapDoveToolkit({ client })` to share a `MapDove` client;
  `include: ['mapdove_list_cities', 'mapdove_rankings']` picks a subset. `createMapDoveTools(client)` returns the
  array directly.
- Schemas are zod objects; out-of-range input is rejected before any request.
- Results are compact JSON (map geometry dropped, long lists capped at about 12 000 characters) followed by a note
  for the model. MapDove API errors (a plan limit, an unknown slug) come back as the tool's answer.
- The site check's `nearby_visits` is the **sum** of modeled visits to the places near the site (one person visiting
  several places counts more than once), not a count of people. MapDove has no zoning, ownership, parcel price or
  lease data; those checks always come back `not_covered`, and the tool tells the model never to estimate them.

For every MapDove tool (31) instead of this fixed set, load the hosted MCP server with `@langchain/mcp-adapters`:
`{ mapdove: { transport: 'http', url: 'https://api.mapdove.com/mcp', headers: { Authorization: 'Bearer ms_live_…' } } }`.

`@langchain/core` 1.x is a peer dependency; `zod` 4 comes with the package.

## Develop and publish

```bash
pnpm --filter @mapdove/langchain test        # builds @mapdove/sdk first; fetch is mocked
pnpm --filter @mapdove/langchain build
cd integrations/langchain-js && pnpm publish --access public --dry-run   # then without --dry-run
```

Publish `@mapdove/sdk` first: `pnpm publish` turns the `workspace:^` dependency into `^<its version>`.
