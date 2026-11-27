# langchain-mapdove

LangChain tools for [MapDove](https://mapdove.com): places, brands and markets with modeled foot traffic, trade
areas, demographics and site selection, over the official [`mapdove`](https://pypi.org/project/mapdove/) Python client.

Visit figures are **modeled estimates**, not measurements.

```bash
pip install langchain-mapdove
export MAPDOVE_API_KEY=ms_live_…   # Settings → API keys (a plan with API access)
```

```python
from langchain.agents import create_agent
from langchain_mapdove import MapDoveToolkit

agent = create_agent("anthropic:claude-sonnet-5-5", tools=MapDoveToolkit().get_tools())
agent.invoke({"messages": [("user", "Run a site check for a café at 30.2672, -97.7431 in Austin.")]})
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
`include=[...]` picks a subset: `MapDoveToolkit(include=["mapdove_list_cities", "mapdove_rankings"])`.

The site check's `nearby_visits` is the **sum** of modeled visits to the places near the site (one person visiting
several places counts more than once): it is not a count of people. MapDove has no zoning, ownership, parcel price or
lease data; those checks always come back `not_covered`, and the tool tells the model never to estimate them.

Tool results are compact JSON (map geometry dropped, long lists capped at about 12 000 characters) followed by a note
for the model. API errors (a plan limit, an unknown slug) come back as the tool's answer so the agent can explain
them.

### Options

- `MapDoveToolkit(api_key=..., base_url=...)` or `MapDoveToolkit(client=MapDove(...), async_client=AsyncMapDove(...))`
  to share clients; with only `client`, `ainvoke` runs the sync client in a thread.
- Each tool also works alone: `MapDoveSiteCheck(api_key="ms_live_…")`.

## Prefer MCP?

LangChain can load every MapDove tool (31) from the hosted MCP server with
[`langchain-mcp-adapters`](https://github.com/langchain-ai/langchain-mcp-adapters) instead:
`{"mapdove": {"transport": "http", "url": "https://api.mapdove.com/mcp", "headers": {"Authorization": "Bearer ms_live_…"}}}`.
This package is for agents that should call the REST API directly with a small, fixed tool set.

## Develop and publish

```bash
sh scripts/test.sh                      # .venv with packages/sdk-python installed from source, then pytest
python -m pip install build twine
python -m build                         # dist/langchain_mapdove-0.1.0-py3-none-any.whl + sdist
twine upload dist/*                     # after `mapdove` itself is on PyPI (it is a dependency)
```

Publish order: `mapdove` (packages/sdk-python) first, then this package. Bump `version` in `pyproject.toml` and
`__version__` in `src/langchain_mapdove/__init__.py` together.
