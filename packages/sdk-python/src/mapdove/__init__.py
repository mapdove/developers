"""Official Python client for the MapDove API (https://mapdove.com/docs/client-libraries).

>>> from mapdove import MapDove
>>> md = MapDove(api_key="ms_live_…")
>>> md.market.overview("austin")["totals"]

Visit figures are modeled estimates, not measurements.
"""
from ._client import DEFAULT_BASE_URL, VERSION, AsyncMapDove, MapDove, link_token
from ._errors import (AuthenticationError, MapDoveError, NotFoundError, PlanLimitError, RateLimitError)
from ._types import (Alert, BrandAffinity, BrandAffinityResult, City, Journeys, JourneySide, MarketOverview,
                     PlaceAffinity, PlacePage, PlaceSummary, VisitorOrigin, VisitorOriginShares, VisitPoint)

__version__ = VERSION
__all__ = [
    "MapDove", "AsyncMapDove", "DEFAULT_BASE_URL", "MapDoveError", "AuthenticationError", "NotFoundError",
    "PlanLimitError", "RateLimitError", "City", "PlaceSummary", "PlacePage", "VisitPoint", "MarketOverview", "Alert",
    "VisitorOrigin", "VisitorOriginShares", "BrandAffinity", "PlaceAffinity", "BrandAffinityResult", "JourneySide",
    "Journeys", "link_token",
]
