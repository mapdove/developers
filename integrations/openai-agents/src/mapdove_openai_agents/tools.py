"""MapDove tools for the OpenAI Agents SDK (``openai-agents``).

Two ways in:

- :func:`mapdove_tools`: function tools that call the MapDove REST API through the official ``mapdove`` client
  (a fixed set of nine tools, strict JSON schemas, your code makes the calls).
- :func:`mapdove_hosted_mcp_tool` / :func:`mapdove_mcp_server`: every MapDove tool (31) from the hosted MCP server,
  called by OpenAI's Responses API (hosted) or by the SDK from your process (Streamable HTTP).

Visit figures are modeled estimates, not measurements.
"""
from __future__ import annotations

import asyncio
import inspect
import json
import os
from dataclasses import dataclass
from typing import Any, Callable, Dict, List, Optional, Sequence

from agents import FunctionTool, HostedMCPTool, RunContextWrapper
from agents.mcp import MCPServerStreamableHttp
from mapdove import DEFAULT_BASE_URL, AsyncMapDove, MapDove, MapDoveError

from ._format import MODELED_NOTE, error_text, to_text

MCP_URL = "https://api.mapdove.com/mcp"

_DATE = "YYYY-MM-DD, or null for the default period (the last 90 days of data)"
_CITY = 'Market slug from mapdove_list_cities, e.g. "austin". A market is a market area: the city and nearby suburbs.'
_CATEGORY = 'Category slug from mapdove_list_categories, e.g. "coffee" or "gym".'
_PLACE = "Place id from mapdove_search_places or another MapDove result."
_POINT = "Only coordinates the user typed or that came from a MapDove result: MapDove has no geocoder."

SITE_CHECK_NOTE = (
    f"{MODELED_NOTE} nearby_visits is the sum of modeled visits to the places within the radius (one person visiting "
    "several places counts more than once): call it modeled visits to nearby places, never foot traffic or a count of "
    "people. Report the verdict and confidence exactly as returned. Zoning, ownership, parcel price and lease comps "
    "are not covered: never estimate them and never advise leasing versus buying."
)


def _s(description: str, kind: str = "string", nullable: bool = False, **extra: Any) -> Dict[str, Any]:
    return {"type": [kind, "null"] if nullable else kind, "description": description, **extra}


def _obj(props: Dict[str, Dict[str, Any]]) -> Dict[str, Any]:
    # Strict mode: every property listed in required (optional ones are nullable), no extra properties.
    return {"type": "object", "properties": props, "required": list(props), "additionalProperties": False}


_RANGE = {"from_date": _s(f"Start date, {_DATE}", nullable=True), "to_date": _s(f"End date, {_DATE}", nullable=True)}


class InputError(ValueError):
    """Arguments the model can fix (returned to it as the tool's answer)."""


def _range(a: Dict[str, Any]) -> Dict[str, Any]:
    return {"from_": a.get("from_date"), "to": a.get("to_date")}


def _between(a: Dict[str, Any], key: str, lo: float, hi: float, default: Optional[float] = None) -> Optional[float]:
    v = a.get(key)
    if v is None:
        return default
    if not lo <= v <= hi:
        raise InputError(f"{key} must be between {lo:g} and {hi:g}")
    return v


def _drop_none(d: Dict[str, Any]) -> Dict[str, Any]:
    return {k: v for k, v in d.items() if v is not None}


async def _maybe(v: Any) -> Any:
    return await v if inspect.isawaitable(v) else v


def _then(res: Any, fn: Callable[[Any], Any]) -> Any:
    """``fn(res)``, also when ``res`` is an awaitable from the async client."""
    if inspect.isawaitable(res):
        async def chained() -> Any:
            return fn(await res)
        return chained()
    return fn(res)


@dataclass(frozen=True)
class Spec:
    name: str
    description: str
    schema: Dict[str, Any]
    call: Callable[[Any, Dict[str, Any]], Any]
    note: Optional[str] = MODELED_NOTE


def _site_check(c: Any, a: Dict[str, Any]) -> Any:
    if a.get("place_id") is None and (a.get("city") is None or a.get("lng") is None or a.get("lat") is None):
        raise InputError("give place_id, or city with lng and lat")
    _between(a, "radius_m", 100, 1000)
    return c.analyses.site_check(**_drop_none({k: a.get(k) for k in ("category", "place_id", "city", "lng", "lat", "radius_m")}))


def _huff(c: Any, a: Dict[str, Any]) -> Any:
    _between(a, "sqft", 100, 2_000_000)
    _between(a, "brand_strength", 0.6, 1.5)
    return c.analyses.huff(**_drop_none({k: a.get(k) for k in ("city", "category", "lng", "lat", "sqft", "brand_strength")}))


def _trade_area(c: Any, a: Dict[str, Any]) -> Any:
    return _then(c.places.trade_area(a["place_id"]), lambda r: r.get("summary"))


SPECS: Sequence[Spec] = (
    Spec(
        "mapdove_list_cities",
        "Find the markets MapDove covers (every US metro and micro area and rural county, Canada, the UK, Australia, "
        "the UAE and the other Gulf states) by name. Returns slug, name, region, country, currency, units, center "
        "[lng, lat] and population. Call this first to turn a place name into a market slug.",
        _obj({"q": _s('City, county or area name, optionally with the state, e.g. "austin". Null for the largest markets.', nullable=True)}),
        lambda c, a: c.cities.list(q=(a.get("q") or "").strip() or None, limit=20 if (a.get("q") or "").strip() else 25),
        None,
    ),
    Spec(
        "mapdove_list_categories",
        'List place categories (slug, name, number of places). Use it to map words like "gym" or "coffee shop" to a category slug.',
        _obj({}),
        lambda c, a: c.categories.list(),
        None,
    ),
    Spec(
        "mapdove_search_places",
        "Find places in a MapDove market, optionally by category, brand or name, sorted by modeled visits (default), "
        "visit change or name. Each place has id, name, address, category, brand, neighborhood, lng/lat, modeled visits "
        "for the period, the previous period and change_pct.",
        _obj({
            "city": _s(_CITY),
            "q": _s("Text to match in the place name, or null.", nullable=True),
            "category": _s(f"{_CATEGORY} Or null.", nullable=True),
            "brand": _s("Brand slug, or null.", nullable=True),
            "sort": {"type": ["string", "null"], "enum": ["visits", "change", "name", None], "description": "visits (default), change (fastest growing first) or name."},
            "limit": _s("How many places, 1-25 (null: 10).", "integer", nullable=True, minimum=1, maximum=25),
            **_RANGE,
        }),
        lambda c, a: c.places.search(a["city"], q=a.get("q"), category=a.get("category"), brand=a.get("brand"),
                                     sort=a.get("sort"), limit=int(_between(a, "limit", 1, 25, 10)), **_range(a)),
    ),
    Spec(
        "mapdove_place_insights",
        "One place's profile and KPIs for the period: modeled visits, visitors, frequency, dwell time, average daily "
        "visits, year-over-year trend, the category average, its percentile in the market, busiest weekday "
        "(0 = Sunday) and hour.",
        _obj({"place_id": _s(_PLACE, "integer"), **_RANGE}),
        lambda c, a: c.places.get(a["place_id"], **_range(a)),
    ),
    Spec(
        "mapdove_market_overview",
        "A market's overview for the period: total modeled visits and change, visits and share by category, weekly "
        "trend, visits by neighborhood, and the fastest rising and falling places.",
        _obj({"city": _s(_CITY), **_RANGE}),
        lambda c, a: c.market.overview(a["city"], **_range(a)),
    ),
    Spec(
        "mapdove_rankings",
        "Rank the places of one category in a market by modeled visits for the period: rank, visits, change_pct vs. "
        'the previous period, average daily visits, brand and neighborhood. Use it for "top" or "busiest" questions.',
        _obj({"city": _s(_CITY), "category": _s(_CATEGORY),
              "limit": _s("How many places, 1-50 (null: 25).", "integer", nullable=True, minimum=1, maximum=50), **_RANGE}),
        lambda c, a: c.market.rankings(a["city"], a["category"], limit=int(_between(a, "limit", 1, 50, 25)),
                                       **_drop_none({"from": a.get("from_date"), "to": a.get("to_date")})),
    ),
    Spec(
        "mapdove_trade_area",
        "Where a place's modeled visitors come from: the area covering 85% of them, summarized as population, "
        "households, median income and age, education, distance (average and median), customer segments and top "
        "neighborhoods.",
        _obj({"place_id": _s(_PLACE, "integer")}),
        _trade_area,
    ),
    Spec(
        "mapdove_huff_forecast",
        "Uses one analysis. Huff gravity-model forecast for a new store of a category at a point: expected modeled "
        "visits, market share, and which existing competitors it would draw from.",
        _obj({
            "city": _s(_CITY), "category": _s(_CATEGORY),
            "lng": _s(f"Longitude of the candidate store. {_POINT}", "number"),
            "lat": _s(f"Latitude of the candidate store. {_POINT}", "number"),
            "sqft": _s("Store size in square feet, 100-2000000, or null.", "number", nullable=True),
            "brand_strength": _s("0.6-1.5, or null for 1.", "number", nullable=True),
        }),
        _huff,
    ),
    Spec(
        "mapdove_site_check",
        "Uses one analysis. Evaluates one site for a concept (a category, e.g. coffee for a café): an existing place "
        "(place_id) or a point (city, lng, lat). Returns a checklist within radius_m (default 500 m), each check "
        "benchmarked as a percentile against the same market with status good/warn/bad/not_covered and source kind "
        "measured or modeled: nearby_visits (the SUM of modeled visits to the places in range, not a count of people), "
        "road traffic (US only, measured), residents, household income, daytime workers, competition, complementary "
        "places, the nearest anchor, growth and modeled rent pressure; plus a deterministic verdict "
        "(proceed/caution/pass), a confidence 0-1 and recommended actions. Report the verdict and confidence as "
        "returned. Zoning, ownership history, parcel price and lease comps are always not_covered: never estimate "
        "them and never advise leasing versus buying.",
        _obj({
            "category": _s(f"The concept, as a category slug. {_CATEGORY}"),
            "place_id": _s(f"An existing place to check, or null for a point. {_PLACE}", "integer", nullable=True),
            "city": _s(f"With lng and lat for a point, else null. {_CITY}", nullable=True),
            "lng": _s(f"Longitude of the point, or null. {_POINT}", "number", nullable=True),
            "lat": _s(f"Latitude of the point, or null. {_POINT}", "number", nullable=True),
            "radius_m": _s("Radius in meters, 100-1000, or null for 500.", "number", nullable=True),
        }),
        _site_check,
        SITE_CHECK_NOTE,
    ),
)

TOOL_NAMES = tuple(s.name for s in SPECS)


def _make(spec: Spec, client: Any) -> FunctionTool:
    is_async = isinstance(client, AsyncMapDove)

    async def invoke(ctx: RunContextWrapper[Any], args_json: str) -> str:
        try:
            args = json.loads(args_json or "{}")
            if not isinstance(args, dict):
                raise InputError("arguments must be a JSON object")
            if is_async:
                result = await _maybe(spec.call(client, args))
            else:
                # The sync client blocks: run it off the event loop.
                result = await asyncio.to_thread(spec.call, client, args)
            return to_text(result, spec.note)
        except MapDoveError as e:
            return error_text(e)
        except (InputError, KeyError, TypeError, json.JSONDecodeError) as e:
            return f"Invalid arguments for {spec.name}: {e}"

    return FunctionTool(name=spec.name, description=spec.description, params_json_schema=spec.schema,
                        on_invoke_tool=invoke, strict_json_schema=True)


def mapdove_tools(client: Optional[Any] = None, *, api_key: Optional[str] = None, base_url: str = DEFAULT_BASE_URL,
                  include: Optional[Sequence[str]] = None) -> List[FunctionTool]:
    """MapDove's core tools as Agents SDK function tools.

    ``client`` is an :class:`mapdove.AsyncMapDove` (preferred) or :class:`mapdove.MapDove`; without one, an async
    client is made from ``api_key`` or ``MAPDOVE_API_KEY``. ``include`` picks tools by name. Every call is one API call;
    ``mapdove_huff_forecast`` and ``mapdove_site_check`` also use one analysis of the monthly allowance.
    """
    if client is None:
        key = api_key or os.environ.get("MAPDOVE_API_KEY", "")
        if not key:
            raise ValueError("Pass client or api_key, or set MAPDOVE_API_KEY.")
        client = AsyncMapDove(key, base_url=base_url)
    elif not isinstance(client, (MapDove, AsyncMapDove)):
        raise TypeError("client must be a mapdove.MapDove or mapdove.AsyncMapDove")
    specs = list(SPECS)
    if include is not None:
        unknown = set(include) - set(TOOL_NAMES)
        if unknown:
            raise ValueError(f"unknown MapDove tools: {', '.join(sorted(unknown))}")
        specs = [s for s in specs if s.name in include]
    return [_make(s, client) for s in specs]


def _key(api_key: Optional[str]) -> str:
    key = api_key or os.environ.get("MAPDOVE_API_KEY", "")
    if not key:
        raise ValueError("Pass api_key or set MAPDOVE_API_KEY.")
    return key


def mapdove_hosted_mcp_tool(api_key: Optional[str] = None, *, allowed_tools: Optional[Sequence[str]] = None,
                            server_url: str = MCP_URL) -> HostedMCPTool:
    """MapDove's hosted MCP server as a Responses API ``mcp`` tool: OpenAI's servers call MapDove with your API key
    (sent as a header on every request; the key leaves your process). All MapDove tools are read-only, so no
    approval is required. Each tool call counts as one API call; site analyses also use one analysis."""
    config: Dict[str, Any] = {
        "type": "mcp",
        "server_label": "mapdove",
        "server_url": server_url,
        "server_description": "MapDove: places, brands and markets with modeled foot traffic, trade areas, demographics and site selection.",
        "headers": {"Authorization": f"Bearer {_key(api_key)}"},
        "require_approval": "never",
    }
    if allowed_tools is not None:
        config["allowed_tools"] = list(allowed_tools)
    return HostedMCPTool(tool_config=config)  # type: ignore[arg-type]


def mapdove_mcp_server(api_key: Optional[str] = None, *, server_url: str = MCP_URL,
                       timeout_seconds: float = 120) -> MCPServerStreamableHttp:
    """MapDove's hosted MCP server, called from your process over Streamable HTTP. Use it as
    ``async with mapdove_mcp_server() as server: Agent(..., mcp_servers=[server])``. Analyses of national markets can
    take several seconds, hence the long timeout."""
    return MCPServerStreamableHttp(
        params={"url": server_url, "headers": {"Authorization": f"Bearer {_key(api_key)}"}, "timeout": timeout_seconds},
        name="mapdove",
        cache_tools_list=True,
        client_session_timeout_seconds=timeout_seconds,
    )
