# mapdove — the MapDove API client for Python

The official Python client for the [MapDove](https://mapdove.com) API: places with modeled foot traffic, markets,
brands, and site-selection analyses (suitability, Huff forecasts, catchments, tenant gaps, site checks). Sync and `asyncio`
clients on [httpx](https://www.python-httpx.org/), typed, Python 3.9+.

Visit figures are **modeled estimates**, built from open data (places from OpenStreetMap and Overture Maps, census
and population data), not measurements, and no device data is used. See
[how the data is modeled](https://mapdove.com/docs/data-sources).

## Install

```sh
pip install mapdove      # or: uv add mapdove / poetry add mapdove
```

Without Python, the [REST API](https://mapdove.com/docs/api-overview) works with any HTTP client.

## Quick start

Create an API key under **Settings → API keys** in the web app (`ms_live_…`; API access is included from the Pro
plan). Keep it server-side.

```python
import os
from mapdove import MapDove

md = MapDove(api_key=os.environ["MAPDOVE_API_KEY"])

# Coffee shops in the Austin market, busiest first (modeled visits over the latest 30 days)
page = md.places.search("austin", category="coffee", limit=10)
for p in page["items"]:
    print(p["name"], p["visits"], p["change_pct"])

# A market's totals by category
overview = md.market.overview("toronto-on", from_="2026-09-01", to="2026-09-30")
print(overview["totals"])

# A Huff-model forecast for a new site (counts one analysis)
huff = md.analyses.huff(city="austin", category="coffee", lng=-97.7431, lat=30.2672)
```

Markets are identified by slug (`austin`, `new-york-ny`, `toronto-on`, `london-uk`, `dubai`, `riyadh-sa`):
`md.cities.list(q="riyadh")` finds them.

### Async

```python
import asyncio
from mapdove import AsyncMapDove

async def main():
    async with AsyncMapDove(api_key="ms_live_…") as md:
        overview = await md.market.overview("austin")
        async for place in md.places.iterate("austin", category="grocery"):
            print(place["name"])

asyncio.run(main())
```

## Every place in a market

`places.iterate` pages through `/places` (500 per request, each one API call):

```python
rows = [p for p in md.places.iterate("austin", category="coffee")]
```

## Export a whole market as CSV

Paid plans include exports; one call counts one export, whatever the size (a national market has ~170k places).
The file is streamed, never held in memory:

```python
md.cities.export_to_file("austin", "austin-places.csv", dataset="places", from_="2026-09-01", to="2026-09-30")

for row in md.cities.export_rows("austin", dataset="hexes"):   # dicts keyed by the CSV header
    print(row["id"], row["population"])
```

`dataset` is `places` (every place with its modeled visits over the range and the period before), `hexes` (the
hexagon grid with its demographics) or `neighborhoods`.

### GeoJSON and NDJSON

`export_to_file(..., format="geojson")` writes one GeoJSON `FeatureCollection`, `format="ndjson"` one feature per
line; `export_features()` streams the features from NDJSON, for markets too big to load as one document:

```python
for feature in md.cities.export_features("new-york-ny"):
    print(feature["properties"]["name"])
```

### Scheduled export links

Scheduled exports arrive by email, Slack or webhook as signed links. `exports.download_to_file()` downloads the file
at once, from this client's API host and without sending the API key (the link's token authorizes it). Each download
counts one export; an expired link raises `MapDoveError` with status 410 (`link_expired`), a forged one 403.

```python
md.exports.download_to_file(link_from_webhook, "export.csv")   # or just the token
```

## Journeys, affinity and visitor origin

```python
journeys = md.places.journeys(place_id)           # where visitors go before and after (same day)
affinity = md.places.affinity(place_id)           # brands they over-index on, with lift
origin = md.places.visitor_origin(place_id)       # local residents, other markets, travellers
market = md.cities.visitor_origin("austin")
brand = md.brands.affinity("starbucks", city="austin")
```

All modeled from the same open data as visits, never from devices. `md.public_trends()` returns the public chain
and category trend indexes per country.

## Ask MapDove's AI assistant

`md.agent.ask` puts a plain-language question to MapDove's AI assistant (Pro, Business and Enterprise). It answers from
MapDove's own analyses, which it runs as your key's member, and returns the answer (sanitized Markdown) together with
the tool results it read. It never changes anything in your workspace.

```python
r = md.agent.ask("Which coffee chains grew fastest in Austin last quarter?", locale="en")
print(r["answer"])                             # Markdown; visit figures are modeled estimates
for t in r["tools"]:
    print(t["name"], t["ok"], t["result_summary"])
nxt = md.agent.ask("And in Dallas?", conversation_id=r["conversation_id"])
md.agent.delete_conversation(r["conversation_id"])
```

Each ask uses one assistant message of the monthly allowance (given back when no answer comes out) plus the
analyses its tools use, and no API call, so it is never retried. A turn can take up to 150 seconds; the request waits up to
`timeout` seconds (default 180). Server-sent events (`stream: true`) are documented in the [API reference](https://mapdove.com/docs/api-overview) ("Ask API").

## Errors, plan limits and retries

| Exception | When |
|---|---|
| `AuthenticationError` | 401 / 403: a missing or revoked key |
| `NotFoundError` | 404 |
| `PlanLimitError` | 402 `plan_limit`: not in your plan, or a monthly allowance (API calls, analyses) is used up |
| `RateLimitError` | 429 `rate_limited` (`retry_after` in seconds when given) |
| `MapDoveError` | anything else; `status == 0` for network errors and timeouts |

Every error has `status`, `code`, `message` and `request_id` (quote it to support).

Idempotent requests (GET, PUT, DELETE) are retried up to `max_retries` times (default 3) on 429, 5xx and network
errors, honouring `Retry-After`, else with exponential backoff. Analyses (POST) are never retried, so an analysis is
never counted twice. Plan limits are never retried.

```python
md = MapDove(api_key="…", max_retries=5, timeout=120)
```

## Other endpoints

Everything an API key can call has a helper: `cities`, `places`, `market`, `brands`, `categories`, `segments`,
`analyses`, `projects`, `favorites`, `alerts`, `exports`, `dataset()`, `plans()`, `public_markets()`,
`public_trends()`. For anything else,
`md.request("GET", "/path", params)`. The full contract is the [API reference](https://mapdove.com/docs/api-overview).

## GIS (QGIS, ArcGIS)

The OGC API – Features service (`https://api.mapdove.com/ogc`) is meant for GIS clients rather than this library:
see [GIS connections](https://mapdove.com/docs/gis-connections).

## Versioning

Semantic versioning. The API itself is versioned in its path (`/api/v1`); additions to it ship in minor releases
of this client, and a breaking change to a helper's signature only in a major release.

## Licence

MIT.
