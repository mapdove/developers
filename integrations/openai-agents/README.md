# mapdove-openai-agents

[MapDove](https://mapdove.com) for the [OpenAI Agents SDK](https://openai.github.io/openai-agents-python/): places,
brands and markets with modeled foot traffic, trade areas, demographics and site selection.

Visit figures are **modeled estimates**, not measurements.

```bash
pip install mapdove-openai-agents
export MAPDOVE_API_KEY=ms_live_…   # Settings → API keys (a plan with API access)
```

Three ways to give an agent MapDove, pick one:

| | Tools | Who calls MapDove | Use it when |
|---|---|---|---|
| `mapdove_tools()` | 9 function tools over the `mapdove` client | your process (REST API) | you want a small fixed tool set and full control |
| `mapdove_mcp_server()` | all 31 MapDove tools | your process (hosted MCP server, Streamable HTTP) | you want every tool and the key to stay on your side |
| `mapdove_hosted_mcp_tool()` | all 31 MapDove tools | OpenAI's servers (Responses API `mcp` tool) | you want no tool round-trips through your process |

```python
from agents import Agent, Runner
from mapdove_openai_agents import mapdove_tools, mapdove_mcp_server, mapdove_hosted_mcp_tool

agent = Agent(name="Location analyst", tools=mapdove_tools())

async with mapdove_mcp_server() as mapdove:
    agent = Agent(name="Location analyst", mcp_servers=[mapdove])

agent = Agent(name="Location analyst", tools=[mapdove_hosted_mcp_tool(allowed_tools=["list_cities", "rankings"])])
```

Runnable versions are in [`examples/`](examples/).

With `mapdove_hosted_mcp_tool`, your MapDove API key is sent to OpenAI as a request header so its servers can call
MapDove for you. Use the other two if that isn't acceptable. Every MapDove tool is read-only, so the hosted tool is
configured with `require_approval: "never"`.

## Function tools

`mapdove_list_cities`, `mapdove_list_categories`, `mapdove_search_places`, `mapdove_place_insights`,
`mapdove_market_overview`, `mapdove_rankings`, `mapdove_trade_area`, `mapdove_huff_forecast` (**uses one analysis**)
and `mapdove_site_check` (**uses one analysis**).

- Strict JSON schemas: optional arguments are nullable and always present, as the SDK's strict mode requires.
- Results are compact JSON (map geometry dropped, long lists capped at about 12 000 characters) followed by a note
  for the model. API errors and bad arguments come back as the tool's answer.
- `mapdove_tools(client)` takes a `mapdove.AsyncMapDove` (preferred) or `mapdove.MapDove` (run in a thread);
  `include=[...]` picks a subset.
- The site check's `nearby_visits` is the **sum** of modeled visits to the places near the site (one person visiting
  several places counts more than once), not a count of people. MapDove has no zoning, ownership, parcel price or
  lease data: those checks always come back `not_covered`, and the tool tells the model never to estimate them.

Usage: with an API key every MapDove call (function tool or MCP tool call) counts as one API call of your plan; the
site analyses also use one analysis of the monthly allowance.

## Develop and publish

```bash
sh scripts/test.sh            # .venv with packages/sdk-python installed from source, then pytest (mocked HTTP)
python -m pip install build twine
python -m build
twine upload dist/*           # after `mapdove` (packages/sdk-python) is on PyPI
```

Bump `version` in `pyproject.toml` and `__version__` in `src/mapdove_openai_agents/__init__.py` together.
