"""LangChain tools over the MapDove Python client (``mapdove``).

Each tool is a :class:`~langchain_core.tools.BaseTool` with a pydantic input schema. Tools build their client lazily
from ``api_key`` (or the ``MAPDOVE_API_KEY`` environment variable), or share one passed as ``client`` /
``async_client`` (:class:`MapDoveToolkit` does that). Every call is one MapDove API call; the site analyses
(``mapdove_huff_forecast``, ``mapdove_site_check``) also use one analysis of the workspace's monthly allowance.

Visit figures are modeled estimates, not measurements.
"""
from __future__ import annotations

import inspect
import os
from typing import Any, Callable, Dict, Literal, Optional, Type

from langchain_core.callbacks import AsyncCallbackManagerForToolRun, CallbackManagerForToolRun
from langchain_core.tools import BaseTool, ToolException
from mapdove import DEFAULT_BASE_URL, MapDove, MapDoveError
from pydantic import BaseModel, ConfigDict, Field, PrivateAttr, SecretStr, model_validator

from ._format import MODELED_NOTE, error_text, to_text

_DATE = "YYYY-MM-DD (optional; omit both dates for the last 90 days of data)"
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


class MapDoveBaseTool(BaseTool):
    """Shared plumbing: the client, error handling and output formatting."""

    model_config = ConfigDict(arbitrary_types_allowed=True)

    api_key: Optional[SecretStr] = Field(default=None, exclude=True)
    """An API key (``ms_live_…``). Defaults to the ``MAPDOVE_API_KEY`` environment variable."""
    base_url: str = DEFAULT_BASE_URL
    client: Optional[Any] = Field(default=None, exclude=True)
    """A :class:`mapdove.MapDove` to use (shared between tools)."""
    async_client: Optional[Any] = Field(default=None, exclude=True)
    """An :class:`mapdove.AsyncMapDove` for ``ainvoke``; without one, async calls run the sync client in a thread."""
    handle_tool_error: bool = True
    """MapDove errors (plan limits, bad slugs) go back to the model as the tool's answer."""
    handle_validation_error: Any = Field(default=None, exclude=True)
    """Invalid arguments go back to the model too (set in ``__init__``: the message names the tool)."""

    note: Optional[str] = Field(default=MODELED_NOTE, exclude=True)

    _own_client: Optional[MapDove] = PrivateAttr(default=None)

    @model_validator(mode="after")
    def _needs_a_key(self) -> "MapDoveBaseTool":
        if self.client is None and self.async_client is None and not self._key():
            raise ValueError("Pass api_key, client or async_client, or set MAPDOVE_API_KEY.")
        if self.handle_validation_error is None:
            name = self.name
            self.handle_validation_error = lambda e: f"Invalid arguments for {name}: {_validation_message(e)}"
        return self

    def _key(self) -> str:
        return self.api_key.get_secret_value() if self.api_key else os.environ.get("MAPDOVE_API_KEY", "")

    def _sync(self) -> MapDove:
        if self.client is not None:
            return self.client
        if self.async_client is not None and self.api_key is None:
            # Not a client from MAPDOVE_API_KEY behind the caller's back: it may be another workspace's key.
            raise ToolException(f"{self.name} has only an async client: call it with ainvoke, or also pass client or api_key.")
        if self._own_client is None:
            self._own_client = MapDove(self._key(), base_url=self.base_url)
        return self._own_client

    def _call(self, c: Any, args: Dict[str, Any]) -> Any:
        """Calls the endpoint on a sync or async client (the async one returns an awaitable)."""
        raise NotImplementedError

    def _run(self, run_manager: Optional[CallbackManagerForToolRun] = None, **kwargs: Any) -> str:
        try:
            return to_text(self._call(self._sync(), kwargs), self.note)
        except MapDoveError as e:
            raise ToolException(error_text(e)) from e

    async def _arun(self, run_manager: Optional[AsyncCallbackManagerForToolRun] = None, **kwargs: Any) -> str:
        if self.async_client is None:
            return await super()._arun(**kwargs)
        try:
            return to_text(await self._call(self.async_client, kwargs), self.note)
        except MapDoveError as e:
            raise ToolException(error_text(e)) from e


def _validation_message(e: Exception) -> str:
    """Pydantic's errors in one line, without its documentation links."""
    errors = getattr(e, "errors", None)
    if callable(errors):
        parts = []
        for err in errors():
            loc = ".".join(str(x) for x in err.get("loc", ()))
            msg = str(err.get("msg", "")).removeprefix("Value error, ")
            parts.append(f"{loc}: {msg}" if loc else msg)
        return "; ".join(parts)
    return str(e)


def _then(res: Any, fn: Callable[[Any], Any]) -> Any:
    """``fn(res)``, also when ``res`` is an awaitable from the async client."""
    if inspect.isawaitable(res):
        async def chained() -> Any:
            return fn(await res)
        return chained()
    return fn(res)


def _drop_none(d: Dict[str, Any]) -> Dict[str, Any]:
    return {k: v for k, v in d.items() if v is not None}


# ---------------------------------------------------------------- lookups


class ListCitiesInput(BaseModel):
    q: Optional[str] = Field(default=None, description='City, county or area name, optionally with the state, e.g. "austin" or "portland or". Omit for the largest markets.')


class MapDoveListCities(MapDoveBaseTool):
    name: str = "mapdove_list_cities"
    description: str = (
        "Find the markets MapDove covers (every US metro and micro area and rural county, Canada, the UK, Australia, "
        "the UAE and the other Gulf states) by name. Returns slug, name, region, country, currency, units, center "
        "[lng, lat] and population. Call this first to turn a place name into a market slug."
    )
    args_schema: Type[BaseModel] = ListCitiesInput
    note: Optional[str] = None

    def _call(self, c: Any, args: Dict[str, Any]) -> Any:
        q = (args.get("q") or "").strip()
        return c.cities.list(q=q or None, limit=20 if q else 25)


class NoInput(BaseModel):
    pass


class MapDoveListCategories(MapDoveBaseTool):
    name: str = "mapdove_list_categories"
    description: str = 'List place categories (slug, name, number of places). Use it to map words like "gym" or "coffee shop" to a category slug.'
    args_schema: Type[BaseModel] = NoInput
    note: Optional[str] = None

    def _call(self, c: Any, args: Dict[str, Any]) -> Any:
        return c.categories.list()


# ---------------------------------------------------------------- places and markets


class SearchPlacesInput(BaseModel):
    city: str = Field(description=_CITY)
    q: Optional[str] = Field(default=None, description="Text to match in the place name.")
    category: Optional[str] = Field(default=None, description=_CATEGORY)
    brand: Optional[str] = Field(default=None, description="Brand slug.")
    sort: Optional[Literal["visits", "change", "name"]] = Field(default=None, description="visits (default), change (fastest growing first) or name.")
    limit: int = Field(default=10, ge=1, le=25, description="How many places, 1-25.")
    from_date: Optional[str] = Field(default=None, description=f"Start date, {_DATE}")
    to_date: Optional[str] = Field(default=None, description=f"End date, {_DATE}")


class MapDoveSearchPlaces(MapDoveBaseTool):
    name: str = "mapdove_search_places"
    description: str = (
        "Find places in a MapDove market, optionally by category, brand or name, sorted by modeled visits (default), "
        "visit change or name. Each place has id, name, address, category, brand, neighborhood, lng/lat, modeled visits "
        "for the period, the previous period and change_pct."
    )
    args_schema: Type[BaseModel] = SearchPlacesInput

    def _call(self, c: Any, args: Dict[str, Any]) -> Any:
        return c.places.search(args["city"], q=args.get("q"), category=args.get("category"), brand=args.get("brand"),
                               sort=args.get("sort"), limit=args.get("limit") or 10, from_=args.get("from_date"),
                               to=args.get("to_date"))


class PlaceInput(BaseModel):
    place_id: int = Field(description=_PLACE)
    from_date: Optional[str] = Field(default=None, description=f"Start date, {_DATE}")
    to_date: Optional[str] = Field(default=None, description=f"End date, {_DATE}")


class MapDovePlaceInsights(MapDoveBaseTool):
    name: str = "mapdove_place_insights"
    description: str = (
        "One place's profile and KPIs for the period: modeled visits, visitors, frequency, dwell time, average daily "
        "visits, year-over-year trend, the category average, its percentile in the market, busiest weekday "
        "(0 = Sunday) and hour."
    )
    args_schema: Type[BaseModel] = PlaceInput

    def _call(self, c: Any, args: Dict[str, Any]) -> Any:
        return c.places.get(args["place_id"], from_=args.get("from_date"), to=args.get("to_date"))


class PlaceIdInput(BaseModel):
    place_id: int = Field(description=_PLACE)


class MapDoveTradeArea(MapDoveBaseTool):
    name: str = "mapdove_trade_area"
    description: str = (
        "Where a place's modeled visitors come from: the area covering 85% of them, summarized as population, "
        "households, median income and age, education, distance (average and median), customer segments and top "
        "neighborhoods."
    )
    args_schema: Type[BaseModel] = PlaceIdInput

    def _call(self, c: Any, args: Dict[str, Any]) -> Any:
        return _then(c.places.trade_area(args["place_id"]), lambda r: r.get("summary"))


class CityRangeInput(BaseModel):
    city: str = Field(description=_CITY)
    from_date: Optional[str] = Field(default=None, description=f"Start date, {_DATE}")
    to_date: Optional[str] = Field(default=None, description=f"End date, {_DATE}")


class MapDoveMarketOverview(MapDoveBaseTool):
    name: str = "mapdove_market_overview"
    description: str = (
        "A market's overview for the period: total modeled visits and change, visits and share by category, weekly "
        "trend, visits by neighborhood, and the fastest rising and falling places."
    )
    args_schema: Type[BaseModel] = CityRangeInput

    def _call(self, c: Any, args: Dict[str, Any]) -> Any:
        return c.market.overview(args["city"], from_=args.get("from_date"), to=args.get("to_date"))


class RankingsInput(BaseModel):
    city: str = Field(description=_CITY)
    category: str = Field(description=_CATEGORY)
    limit: int = Field(default=25, ge=1, le=50, description="How many places, 1-50.")
    from_date: Optional[str] = Field(default=None, description=f"Start date, {_DATE}")
    to_date: Optional[str] = Field(default=None, description=f"End date, {_DATE}")


class MapDoveRankings(MapDoveBaseTool):
    name: str = "mapdove_rankings"
    description: str = (
        "Rank the places of one category in a market by modeled visits for the period: rank, visits, change_pct vs. "
        'the previous period, average daily visits, brand and neighborhood. Use it for "top" or "busiest" questions.'
    )
    args_schema: Type[BaseModel] = RankingsInput

    def _call(self, c: Any, args: Dict[str, Any]) -> Any:
        return c.market.rankings(args["city"], args["category"], limit=args.get("limit") or 25,
                                 **_drop_none({"from": args.get("from_date"), "to": args.get("to_date")}))


# ---------------------------------------------------------------- analyses (one analysis each)


class HuffInput(BaseModel):
    city: str = Field(description=_CITY)
    category: str = Field(description=_CATEGORY)
    lng: float = Field(description=f"Longitude of the candidate store. {_POINT}")
    lat: float = Field(description=f"Latitude of the candidate store. {_POINT}")
    sqft: Optional[float] = Field(default=None, ge=100, le=2_000_000, description="Store size in square feet (optional).")
    brand_strength: Optional[float] = Field(default=None, ge=0.6, le=1.5, description="0.6-1.5, default 1 (optional).")


class MapDoveHuffForecast(MapDoveBaseTool):
    name: str = "mapdove_huff_forecast"
    description: str = (
        "Uses one analysis. Huff gravity-model forecast for a new store of a category at a point: expected modeled "
        "visits, market share, and which existing competitors it would draw from."
    )
    args_schema: Type[BaseModel] = HuffInput

    def _call(self, c: Any, args: Dict[str, Any]) -> Any:
        return c.analyses.huff(**_drop_none({k: args.get(k) for k in ("city", "category", "lng", "lat", "sqft", "brand_strength")}))


class SiteCheckInput(BaseModel):
    category: str = Field(description=f"The concept, as a category slug. {_CATEGORY}")
    place_id: Optional[int] = Field(default=None, description=f"An existing place to check. {_PLACE}")
    city: Optional[str] = Field(default=None, description=f"With lng and lat, for a point. {_CITY}")
    lng: Optional[float] = Field(default=None, description=f"Longitude of the point. {_POINT}")
    lat: Optional[float] = Field(default=None, description=f"Latitude of the point. {_POINT}")
    radius_m: Optional[float] = Field(default=None, ge=100, le=1000, description="Radius in meters, 100-1000, default 500.")

    @model_validator(mode="after")
    def _site(self) -> "SiteCheckInput":
        if self.place_id is None and (self.city is None or self.lng is None or self.lat is None):
            raise ValueError("give place_id, or city with lng and lat")
        return self


class MapDoveSiteCheck(MapDoveBaseTool):
    name: str = "mapdove_site_check"
    description: str = (
        "Uses one analysis. Evaluates one site for a concept (a category, e.g. coffee for a café): an existing place "
        "(place_id) or a point (city, lng, lat). Returns a checklist within radius_m (default 500 m), each check "
        "benchmarked as a percentile against the same market with status good/warn/bad/not_covered and source kind "
        "measured or modeled: nearby_visits (the SUM of modeled visits to the places in range, not a count of people), "
        "road traffic (US only, measured), residents, household income, daytime workers, competition, complementary "
        "places, the nearest anchor, growth and modeled rent pressure; plus a deterministic verdict "
        "(proceed/caution/pass), a confidence 0-1 and recommended actions. Report the verdict and confidence as "
        "returned. Zoning, ownership history, parcel price and lease comps are always not_covered: never estimate "
        "them and never advise leasing versus buying."
    )
    args_schema: Type[BaseModel] = SiteCheckInput
    note: Optional[str] = SITE_CHECK_NOTE

    def _call(self, c: Any, args: Dict[str, Any]) -> Any:
        return c.analyses.site_check(**_drop_none({k: args.get(k) for k in ("category", "place_id", "city", "lng", "lat", "radius_m")}))


ALL_TOOLS = (
    MapDoveListCities, MapDoveListCategories, MapDoveSearchPlaces, MapDovePlaceInsights, MapDoveMarketOverview,
    MapDoveRankings, MapDoveTradeArea, MapDoveHuffForecast, MapDoveSiteCheck,
)

__all__ = [
    "MapDoveBaseTool", "MapDoveListCities", "MapDoveListCategories", "MapDoveSearchPlaces", "MapDovePlaceInsights",
    "MapDoveMarketOverview", "MapDoveRankings", "MapDoveTradeArea", "MapDoveHuffForecast", "MapDoveSiteCheck",
    "ALL_TOOLS", "SITE_CHECK_NOTE",
]
