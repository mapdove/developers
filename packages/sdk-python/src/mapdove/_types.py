"""Type hints for the most used responses (docs/API.md is the full contract). Responses are plain dicts; these
TypedDicts describe their keys for editors and type checkers. Visit figures are modeled estimates, not measurements."""
from __future__ import annotations

import sys
from typing import Any, Dict, List, Optional

if sys.version_info >= (3, 11):
    from typing import NotRequired, TypedDict
else:  # pragma: no cover
    from typing_extensions import NotRequired, TypedDict  # type: ignore


class City(TypedDict):
    id: int
    slug: str
    name: str
    region: str
    country: str
    timezone: str
    currency: str
    units: str  # "imperial" | "metric"
    avg_speed_kmh: float
    center: List[float]  # [lng, lat]
    zoom: float
    bbox: List[float]  # [minLng, minLat, maxLng, maxLat]
    description: str
    places: int
    population: int


class PlaceSummary(TypedDict):
    id: int
    name: str
    address: str
    city: str
    category: Dict[str, Any]  # {slug, name, color, icon}
    brand: Optional[Dict[str, str]]  # {slug, name}
    neighborhood: Optional[str]
    lng: float
    lat: float
    sqft: int
    visits: int
    visits_prev: int
    change_pct: Optional[float]
    avg_daily_visits: float
    rank_in_category: int
    distance_km: NotRequired[float]


class PlacePage(TypedDict):
    total: int
    items: List[PlaceSummary]


class VisitPoint(TypedDict):
    date: str
    visits: int
    visitors: int
    dwell_min: float


class MarketTotals(TypedDict):
    visits: int
    visits_prev: int
    change_pct: Optional[float]


class MarketOverview(TypedDict):
    range: Dict[str, str]
    totals: MarketTotals
    by_category: List[Dict[str, Any]]
    trend: List[Dict[str, Any]]
    top_movers: Dict[str, List[PlaceSummary]]
    by_neighborhood: List[Dict[str, Any]]


class Alert(TypedDict):
    id: str
    place_id: int
    place_name: str
    metric: str
    direction: str
    threshold_pct: float
    active: bool
    created_at: str
    triggered: bool
    last_change_pct: Optional[float]


class VisitorOriginShares(TypedDict):
    local: float
    other_markets: float
    travellers: float
    out_of_market: float


class VisitorOrigin(TypedDict):
    shares: VisitorOriginShares
    other_markets: List[Dict[str, Any]]  # {slug, name, share}
    hotels_nearby: NotRequired[int]  # place origin only
    places_sampled: NotRequired[int]  # market origin only


class BrandAffinity(TypedDict):
    slug: str
    name: str
    color: str
    category: str
    share: float
    market_share: float
    lift: float
    locations_nearby: int


class PlaceAffinity(TypedDict):
    brands: List[BrandAffinity]
    model: Dict[str, Any]


class BrandAffinityResult(TypedDict):
    brands: List[BrandAffinity]
    locations: int
    locations_sampled: int


class JourneySide(TypedDict):
    share: float
    places: List[Dict[str, Any]]  # {place: PlaceSummary, share}
    categories: List[Dict[str, Any]]  # {category, share}
    brands: List[Dict[str, Any]]


class Journeys(TypedDict):
    before: JourneySide
    after: JourneySide
    model: Dict[str, Any]


__all__ = ["City", "PlaceSummary", "PlacePage", "VisitPoint", "MarketTotals", "MarketOverview", "Alert",
           "VisitorOriginShares", "VisitorOrigin", "BrandAffinity", "PlaceAffinity", "BrandAffinityResult",
           "JourneySide", "Journeys"]
