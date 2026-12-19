# @mapdove/sdk — the MapDove API client for TypeScript and JavaScript

The official client for the [MapDove](https://mapdove.com) API: places with modeled foot traffic, markets, brands,
and site-selection analyses (suitability, Huff forecasts, catchments, tenant gaps, site checks). Typed, dependency-free (it uses
the platform's `fetch`), for Node 18+, browsers, Deno and Bun.

Visit figures are **modeled estimates**, built from open data (places from OpenStreetMap and Overture Maps, census
and population data), not measurements, and no device data is used. See
[how the data is modeled](https://mapdove.com/docs/data-sources).

## Install

```sh
npm install @mapdove/sdk      # or: pnpm add @mapdove/sdk / yarn add @mapdove/sdk / bun add @mapdove/sdk
```

Without a JavaScript runtime, the [REST API](https://mapdove.com/docs/api-overview) works with any HTTP client.

## Quick start

Create an API key under **Settings → API keys** in the web app (`ms_live_…`; API access is included from the Pro
plan). Keep it server-side: never ship it in a public web page.

```ts
import { MapDove } from '@mapdove/sdk';

const md = new MapDove({ apiKey: process.env.MAPDOVE_API_KEY! });

// Coffee shops in the Austin market, busiest first (modeled visits over the latest 30 days)
const { items } = await md.places.search({ city: 'austin', category: 'coffee', limit: 10 });
for (const p of items) console.log(p.name, p.visits, p.change_pct);

// A market's totals by category
const overview = await md.market.overview('toronto-on', { from: '2026-09-01', to: '2026-09-30' });

// A Huff-model forecast for a new site (counts one analysis)
const huff = await md.analyses.huff({ city: 'austin', category: 'coffee', lng: -97.7431, lat: 30.2672 });
```

Markets are identified by slug (`austin`, `new-york-ny`, `toronto-on`, `london-uk`, `dubai`, `riyadh-sa`):
`md.cities.list({ q: 'riyadh' })` finds them. Every response type (`PlaceSummary`, `MarketOverview`, `HuffResult`, …)
is exported.

## Every place in a market

`places.iterate` pages through `/places` (500 per request, each one API call):

```ts
for await (const p of md.places.iterate({ city: 'austin', category: 'grocery' })) console.log(p.name);
```

## Export a whole market as CSV

Paid plans include exports; one call counts one export, whatever the size (a national market has ~170k places).
The response is streamed:

```ts
import { createWriteStream } from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { csvRows } from '@mapdove/sdk';

const res = await md.cities.exportCsv('austin', { dataset: 'places', from: '2026-09-01', to: '2026-09-30' });
await pipeline(Readable.fromWeb(res.body!), createWriteStream('austin-places.csv'));

// or row by row, without writing a file
for await (const row of csvRows(await md.cities.exportCsv('austin', { dataset: 'hexes' }))) console.log(row.population);
```

`dataset` is `places` (every place with its modeled visits over the range and the period before), `hexes` (the
hexagon grid with its demographics) or `neighborhoods`.

### GeoJSON and NDJSON

The same exports come as one GeoJSON `FeatureCollection` (`cities.exportGeojson`) or as newline-delimited GeoJSON
(`cities.exportNdjson`, one feature per line), or `cities.export(slug, { format })`:

```ts
import { ndjsonFeatures } from '@mapdove/sdk';
for await (const f of ndjsonFeatures(await md.cities.exportNdjson('new-york-ny'))) console.log(f.properties.name);
```

### Scheduled export links

Scheduled exports arrive by email, Slack or webhook as signed links. `exports.download()` fetches the file at once,
from this client's API host and without sending the API key (the link's token authorizes it). Each download counts
one export; an expired link fails with `410 link_expired`, a forged one `403 link_invalid`.

```ts
const res = await md.exports.download(linkFromWebhook);   // or just the token
await pipeline(Readable.fromWeb(res.body!), createWriteStream('export.csv'));
```

## Journeys, affinity and visitor origin

```ts
const journeys = await md.places.journeys(placeId);                 // where visitors go before and after (same day)
const affinity = await md.places.affinity(placeId);                 // brands they over-index on, with lift
const origin = await md.places.visitorOrigin(placeId);              // local residents, other markets, travellers
const market = await md.cities.visitorOrigin('austin');
const brand = await md.brands.affinity('starbucks', { city: 'austin' });
```

All modeled from the same open data as visits, never from devices. `md.publicTrends()` returns the public chain and
category trend indexes per country.

## Ask MapDove's AI assistant

`md.agent.ask` puts a plain-language question to MapDove's AI assistant (Pro, Business and Enterprise). It answers from
MapDove's own analyses, which it runs as your key's member, and returns the answer (sanitized Markdown) together with
the tool results it read. It never changes anything in your workspace.

```ts
const r = await md.agent.ask({ question: 'Which coffee chains grew fastest in Austin last quarter?', locale: 'en' });
console.log(r.answer);                         // Markdown; visit figures are modeled estimates
for (const t of r.tools) console.log(t.name, t.ok, t.result_summary);
const next = await md.agent.ask({ question: 'And in Dallas?', conversation_id: r.conversation_id });
await md.agent.deleteConversation(r.conversation_id);
```

Each ask uses one assistant message of the monthly allowance (given back when no answer comes out) plus the
analyses its tools use, and no API call, so it is never retried. A turn can take up to 150 seconds; the request waits up to
`timeoutMs` (default 180 000). Server-sent events (`stream: true`) are documented in the [API reference](https://mapdove.com/docs/api-overview) ("Ask API").

## Errors, plan limits and retries

| Class | When |
|---|---|
| `AuthenticationError` | 401 / 403: a missing or revoked key |
| `NotFoundError` | 404 |
| `PlanLimitError` | 402 `plan_limit`: not in your plan, or a monthly allowance (API calls, analyses) is used up |
| `RateLimitError` | 429 `rate_limited` (`retryAfter` in seconds when given) |
| `MapDoveError` | the base class; `status === 0` for network errors and timeouts |

Every error has `status`, `code`, `message` and `requestId` (quote it to support).

```ts
import { PlanLimitError } from '@mapdove/sdk';
try {
  await md.cities.exportCsv('austin');
} catch (e) {
  if (e instanceof PlanLimitError) console.log('Exports need a paid plan:', e.message);
  else throw e;
}
```

Idempotent requests (GET, PUT, DELETE) are retried up to `maxRetries` times (default 3) on 429, 5xx and network
errors, honouring `Retry-After`, else with exponential backoff. Analyses (POST) are never retried, so an analysis is
never counted twice. Plan limits are never retried. Every method takes an optional `AbortSignal` where it matters.

```ts
const md = new MapDove({ apiKey, maxRetries: 5, timeoutMs: 120_000 });
```

## Other endpoints

Everything an API key can call has a helper: `cities`, `places`, `market`, `brands`, `categories`, `segments`,
`analyses`, `projects`, `favorites`, `alerts`, `exports`, `dataset()`, `plans()`, `publicMarkets()`, `publicTrends()`. For anything else,
`md.http.request('GET', '/path', { query })`. The full contract is the
[API reference](https://mapdove.com/docs/api-overview).

## GIS (QGIS, ArcGIS)

The OGC API – Features service (`https://api.mapdove.com/ogc`) is meant for GIS clients rather than this library:
see [GIS connections](https://mapdove.com/docs/gis-connections).

## Versioning

Semantic versioning. The API is versioned in its path (`/api/v1`); additions to it ship in minor releases of this
client, and a breaking change to a helper's signature only in a major release.

## Development

`src/types.gen.ts` is generated from MapDove's API contract in its main repository (`pnpm --filter @mapdove/sdk
generate` there, where the build and the tests fail when the copy is stale) and mirrored to
[mapdove/developers](https://github.com/mapdove/developers) as is: don't edit it by hand.

## Licence

MIT.
