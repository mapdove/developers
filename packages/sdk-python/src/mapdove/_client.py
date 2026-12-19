"""The MapDove API clients: ``MapDove`` (sync) and ``AsyncMapDove`` (asyncio), on httpx.

Both expose the same resources (``client.places.search(...)``); the async client's methods return awaitables.
Responses are the endpoints' JSON as documented in docs/API.md. Visit figures are modeled estimates, not
measurements.
"""
from __future__ import annotations

import asyncio
import csv
import json
import random
import time
from typing import Any, AsyncIterator, Dict, Iterable, Iterator, List, Mapping, Optional, Sequence, Union
from urllib.parse import parse_qs, quote, urlparse

import httpx

from ._errors import MapDoveError, error_for, parse_retry_after

DEFAULT_BASE_URL = "https://api.mapdove.com"
VERSION = "0.1.0"
_IDEMPOTENT = {"GET", "PUT", "DELETE"}
_RETRY_STATUS = {429, 500, 502, 503, 504}

Params = Mapping[str, Any]


def backoff(attempt: int, retry_after: Optional[float] = None, rnd: Optional[float] = None) -> float:
    """Seconds before retry ``attempt`` (0-based): Retry-After when given (max 60 s), else 0.5 × 2^attempt with
    jitter, max 30 s."""
    if retry_after is not None:
        return min(retry_after, 60.0)
    base = min(0.5 * 2 ** attempt, 30.0)
    return base / 2 + (random.random() if rnd is None else rnd) * base / 2


def _params(p: Optional[Params]) -> Dict[str, str]:
    out: Dict[str, str] = {}
    for k, v in (p or {}).items():
        if v is None or v == "":
            continue
        if isinstance(v, bool):
            out[k] = "true" if v else "false"
        elif isinstance(v, (list, tuple)):
            out[k] = ",".join(str(x) for x in v)
        else:
            out[k] = str(v)
    return out


def _seg(v: Union[str, int]) -> str:
    return quote(str(v), safe="")


def link_token(link_or_token: str) -> str:
    """The token of a scheduled export's signed link: the whole link as it arrived by email, Slack or webhook
    (``https://api.mapdove.com/api/v1/exports/download?token=…``), or the token alone."""
    v = link_or_token.strip()
    if not v.lower().startswith(("http://", "https://")):
        return v
    u = urlparse(v)
    if not u.path.endswith("/exports/download"):
        raise ValueError("not a MapDove export link (…/api/v1/exports/download?token=…)")
    t = parse_qs(u.query).get("token", [""])[0]
    if not t:
        raise ValueError("the export link has no token")
    return t


_FORMATS = ("csv", "geojson", "ndjson", "xlsx")


def _export_path(slug: str, fmt: str) -> str:
    if fmt not in _FORMATS:
        raise ValueError(f"format must be one of {', '.join(_FORMATS)}")
    return f"/cities/{_seg(slug)}/export.{fmt}"


def _body(res: httpx.Response) -> Any:
    try:
        return res.json()
    except (json.JSONDecodeError, ValueError):
        return None


class _Base:
    def __init__(self, api_key: str, base_url: str, max_retries: int, timeout: float,
                 headers: Optional[Mapping[str, str]]) -> None:
        if not api_key:
            raise ValueError("api_key is required (create one under Settings → API keys)")
        self._base = base_url.rstrip("/") + "/api/v1"
        self._max_retries = max_retries
        self._headers = {**(headers or {}), "authorization": f"Bearer {api_key}",
                         "user-agent": f"mapdove-python/{VERSION}"}
        self._timeout = timeout
        self.cities = _Cities(self)
        self.places = _Places(self)
        self.market = _Market(self)
        self.brands = _Brands(self)
        self.categories = _Simple(self, "/categories")
        self.segments = _Simple(self, "/segments")
        self.analyses = _Analyses(self)
        self.projects = _Projects(self)
        self.favorites = _Favorites(self)
        self.alerts = _Alerts(self)
        self.exports = _Exports(self)
        self.hooks = _Hooks(self)
        self.parcels = _Parcels(self)
        self.agent = _Agent(self)

    # implemented by the sync and async clients
    def request(self, method: str, path: str, params: Optional[Params] = None, json_body: Any = None,
                timeout: Optional[float] = None) -> Any:
        raise NotImplementedError

    def _paginate(self, params: Params) -> Any:
        raise NotImplementedError

    def _csv(self, path: str, params: Params) -> Any:
        raise NotImplementedError

    def _download(self, path: str, params: Params, dest: str, auth: bool = True) -> Any:
        raise NotImplementedError

    def _ndjson(self, path: str, params: Params) -> Any:
        raise NotImplementedError

    def me(self) -> Any:
        """Who the API key acts as: ``{workspace, user, api_key, events, limits}``. Not metered (a connection
        test)."""
        return self.request("GET", "/me")

    def dataset(self) -> Any:
        """Data provenance: synthetic demo data or open data, with sources and licences."""
        return self.request("GET", "/dataset")

    def plans(self) -> Any:
        """The plan catalogue and limits."""
        return self.request("GET", "/plans")

    def public_markets(self) -> Any:
        """Every market's public profile (census and places; no visits of single places)."""
        return self.request("GET", "/public/markets")

    def public_trends(self) -> Any:
        """Chain and category trends per country (indexes of modeled visits; never totals or single places)."""
        return self.request("GET", "/public/trends")

    def _retryable(self, method: str, status: int) -> bool:
        return method in _IDEMPOTENT and status in _RETRY_STATUS


# ---------------------------------------------------------------- resources (shared by both clients)

class _Resource:
    def __init__(self, c: _Base) -> None:
        self._c = c

    def _get(self, path: str, **params: Any) -> Any:
        return self._c.request("GET", path, params)


class _Simple(_Resource):
    def __init__(self, c: _Base, path: str) -> None:
        super().__init__(c)
        self._path = path

    def list(self) -> Any:
        return self._get(self._path)


class _Cities(_Resource):
    def list(self, q: Optional[str] = None, limit: Optional[int] = None) -> Any:
        """Every market, or a search (every word of ``q`` must match; largest first)."""
        return self._get("/cities", q=q, limit=limit)

    def get(self, slug: str) -> Any:
        return self._get(f"/cities/{_seg(slug)}")

    def hexes(self, slug: str) -> Any:
        """The demographic hexagon grid (GeoJSON)."""
        return self._get(f"/cities/{_seg(slug)}/hexes")

    def neighborhoods(self, slug: str) -> Any:
        return self._get(f"/cities/{_seg(slug)}/neighborhoods")

    def export_rows(self, slug: str, dataset: str = "places", from_: Optional[str] = None,
                    to: Optional[str] = None) -> Any:
        """A whole market's CSV export as rows (dicts keyed by the header), streamed: paid plans, one export per
        call. ``dataset``: ``places`` (every place with its modeled visits over the range), ``hexes`` or
        ``neighborhoods``. Sync client: an iterator; async client: an async iterator."""
        return self._c._csv(f"/cities/{_seg(slug)}/export.csv", {"dataset": dataset, "from": from_, "to": to})

    def export_to_file(self, slug: str, dest: str, dataset: str = "places", from_: Optional[str] = None,
                       to: Optional[str] = None, format: str = "csv") -> Any:
        """Streams a whole market's export to the file ``dest`` (one export) and returns the bytes written.
        ``format``: ``csv`` (default), ``geojson`` (one FeatureCollection), ``ndjson`` (one feature per line) or
        ``xlsx`` (a formatted Excel workbook: a Summary sheet and the rows)."""
        return self._c._download(_export_path(slug, format), {"dataset": dataset, "from": from_, "to": to}, dest)

    def export_features(self, slug: str, dataset: str = "places", from_: Optional[str] = None,
                        to: Optional[str] = None) -> Any:
        """A whole market's export as GeoJSON features (dicts), streamed from the NDJSON format, one at a time:
        for markets too big to load as one document. Sync client: an iterator; async client: an async iterator."""
        return self._c._ndjson(_export_path(slug, "ndjson"), {"dataset": dataset, "from": from_, "to": to})

    def visitor_origin(self, slug: str) -> Any:
        """Where the market's visitors come from: local residents, other markets, travellers (modeled shares)."""
        return self._get(f"/cities/{_seg(slug)}/visitor-origin")


class _Places(_Resource):
    def search(self, city: str, *, category: Optional[str] = None, brand: Optional[str] = None,
               q: Optional[str] = None, bbox: Optional[Sequence[float]] = None,
               neighborhoods: Optional[Sequence[int]] = None, sort: Optional[str] = None,
               limit: Optional[int] = None, offset: Optional[int] = None, from_: Optional[str] = None,
               to: Optional[str] = None) -> Any:
        """Places of a market with their modeled foot traffic: ``{"total", "items": [PlaceSummary]}``."""
        return self._get("/places", city=city, category=category, brand=brand, q=q, bbox=bbox,
                         neighborhoods=neighborhoods, sort=sort, limit=limit, offset=offset, **{"from": from_}, to=to)

    def iterate(self, city: str, **filters: Any) -> Any:
        """Every matching place, page by page (``limit`` per request, default 500; each page is one API call).
        Sync client: an iterator; async client: an async iterator. Filters as in ``search``."""
        if "from_" in filters:
            filters["from"] = filters.pop("from_")
        return self._c._paginate({"city": city, **filters})

    def geojson(self, city: str, **filters: Any) -> Any:
        return self._get("/places/geojson", city=city, **filters)

    def get(self, place_id: int, from_: Optional[str] = None, to: Optional[str] = None) -> Any:
        return self._get(f"/places/{int(place_id)}", **{"from": from_}, to=to)

    def visits(self, place_id: int, from_: Optional[str] = None, to: Optional[str] = None,
               granularity: Optional[str] = None) -> Any:
        return self._get(f"/places/{int(place_id)}/visits", **{"from": from_}, to=to, granularity=granularity)

    def history(self, place_id: int, months: Optional[int] = None) -> Any:
        return self._get(f"/places/{int(place_id)}/history", months=months)

    def hourly(self, place_id: int, from_: Optional[str] = None, to: Optional[str] = None) -> Any:
        return self._get(f"/places/{int(place_id)}/hourly", **{"from": from_}, to=to)

    def trade_area(self, place_id: int) -> Any:
        return self._get(f"/places/{int(place_id)}/trade-area")

    def cross_shopping(self, place_id: int, limit: Optional[int] = None) -> Any:
        return self._get(f"/places/{int(place_id)}/cross-shopping", limit=limit)

    def nearby(self, place_id: int, radius_km: Optional[float] = None, category: Optional[str] = None) -> Any:
        return self._get(f"/places/{int(place_id)}/nearby", radius_km=radius_km, category=category)

    def workforce(self, place_id: int, radius_km: Optional[float] = None) -> Any:
        """US Census LODES jobs around a place (US markets; elsewhere ``available: false``)."""
        return self._get(f"/places/{int(place_id)}/workforce", radius_km=radius_km)

    def seasonality(self, place_id: int, from_: Optional[str] = None, to: Optional[str] = None,
                    threshold: Optional[float] = None) -> Any:
        return self._get(f"/places/{int(place_id)}/seasonality", **{"from": from_}, to=to, threshold=threshold)

    def export_rows(self, place_id: int, from_: Optional[str] = None, to: Optional[str] = None) -> Any:
        """One place's daily visits CSV as rows (paid plans; one export)."""
        return self._c._csv(f"/places/{int(place_id)}/export.csv", {"from": from_, "to": to})

    def export_to_file(self, place_id: int, dest: str, from_: Optional[str] = None, to: Optional[str] = None,
                       format: str = "csv") -> Any:
        """Saves one place's daily visits to the file ``dest`` (paid plans; one export) and returns the bytes
        written. ``format``: ``csv`` (default) or ``xlsx`` (a formatted Excel workbook with a Summary sheet)."""
        if format not in ("csv", "xlsx"):
            raise ValueError("format must be csv or xlsx")
        return self._c._download(f"/places/{int(place_id)}/export.{format}", {"from": from_, "to": to}, dest)

    def compare(self, ids: Sequence[int], from_: Optional[str] = None, to: Optional[str] = None,
                granularity: Optional[str] = None) -> Any:
        return self._get("/compare", ids=list(ids), **{"from": from_}, to=to, granularity=granularity)

    def journeys(self, place_id: int, limit: Optional[int] = None) -> Any:
        """Where the place's visitors go before and after their visit the same day (modeled)."""
        return self._get(f"/places/{int(place_id)}/journeys", limit=limit)

    def affinity(self, place_id: int, limit: Optional[int] = None) -> Any:
        """Brands the place's visitors over-index on, with ``lift`` against the market (modeled)."""
        return self._get(f"/places/{int(place_id)}/affinity", limit=limit)

    def visitor_origin(self, place_id: int) -> Any:
        """Shares of local residents, residents of other markets and travellers among the place's visitors."""
        return self._get(f"/places/{int(place_id)}/visitor-origin")


class _Market(_Resource):
    def overview(self, city: str, from_: Optional[str] = None, to: Optional[str] = None) -> Any:
        return self._get(f"/market/{_seg(city)}/overview", **{"from": from_}, to=to)

    def history(self, city: str, months: Optional[int] = None) -> Any:
        return self._get(f"/market/{_seg(city)}/history", months=months)

    def share(self, city: str, **params: Any) -> Any:
        if "from_" in params:
            params["from"] = params.pop("from_")
        return self._get(f"/market/{_seg(city)}/share", **params)

    def seasonality(self, city: str, **params: Any) -> Any:
        if "from_" in params:
            params["from"] = params.pop("from_")
        return self._get(f"/market/{_seg(city)}/seasonality", **params)

    def migration(self, city: str, direction: Optional[str] = None, limit: Optional[int] = None) -> Any:
        """US markets only (US Census ACS county-to-county flows); elsewhere ``available: false``."""
        return self._get(f"/market/{_seg(city)}/migration", direction=direction, limit=limit)

    def rankings(self, city: str, category: str, **params: Any) -> Any:
        if "from_" in params:
            params["from"] = params.pop("from_")
        return self._get("/rankings", city=city, category=category, **params)


class _Brands(_Resource):
    def list(self, category: Optional[str] = None) -> Any:
        return self._get("/brands", category=category)

    def performance(self, slug: str, from_: Optional[str] = None, to: Optional[str] = None) -> Any:
        return self._get(f"/brands/{_seg(slug)}/performance", **{"from": from_}, to=to)

    def history(self, slug: str, months: Optional[int] = None, city: Optional[str] = None) -> Any:
        return self._get(f"/brands/{_seg(slug)}/history", months=months, city=city)

    def affinity(self, slug: str, city: str, limit: Optional[int] = None) -> Any:
        """Brands this brand's visitors over-index on in one market."""
        return self._get(f"/brands/{_seg(slug)}/affinity", city=city, limit=limit)


class _Analyses(_Resource):
    """Site-selection analyses. Each counts one analysis against the plan's monthly allowance (never retried)."""

    def _post(self, path: str, body: Mapping[str, Any]) -> Any:
        return self._c.request("POST", path, None, dict(body))

    def suitability(self, **body: Any) -> Any:
        return self._post("/sdss/suitability", body)

    def huff(self, **body: Any) -> Any:
        return self._post("/sdss/huff", body)

    def catchment(self, **body: Any) -> Any:
        return self._post("/sdss/catchment", body)

    def compare_sites(self, **body: Any) -> Any:
        return self._post("/sdss/compare-sites", body)

    def workforce(self, **body: Any) -> Any:
        return self._post("/sdss/workforce", body)

    def area(self, **body: Any) -> Any:
        return self._post("/sdss/area", body)

    def tenant_gaps(self, **body: Any) -> Any:
        return self._post("/sdss/tenant-gaps", body)

    def site_check(self, **body: Any) -> Any:
        """A checklist for one site and concept (``category``; ``place_id``, or ``city`` with ``lng``/``lat``;
        ``radius_m``, default 500), benchmarked against its market, with a deterministic verdict and confidence."""
        return self._post("/sdss/site-check", body)


class _Projects(_Resource):
    def list(self) -> Any:
        return self._get("/projects")

    def get(self, project_id: str) -> Any:
        return self._get(f"/projects/{_seg(project_id)}")

    def create(self, name: str, kind: str, city_slug: str, params: Mapping[str, Any], result: Any = None,
               notes: Optional[str] = None) -> Any:
        body = {"name": name, "kind": kind, "city_slug": city_slug, "params": dict(params)}
        if result is not None:
            body["result"] = result
        if notes is not None:
            body["notes"] = notes
        return self._c.request("POST", "/projects", None, body)

    def update(self, project_id: str, **fields: Any) -> Any:
        return self._c.request("PATCH", f"/projects/{_seg(project_id)}", None, fields)

    def delete(self, project_id: str) -> Any:
        return self._c.request("DELETE", f"/projects/{_seg(project_id)}")


class _Parcels(_Resource):
    """Land parcels from the open cadastres (docs/API.md "Land parcels"); not analyses."""

    def sources(self) -> Any:
        """Loaded cadastres with their vector tile URL templates. Tiles are binary MVT for map renderers (point a map
        or GIS client at the template with your key), so there is no per-tile helper."""
        return self._get("/parcels/sources")

    def at(self, lng: float, lat: float) -> Any:
        """The parcel at a point: area, land use and last sale where the source has them; ``available: false``
        outside every loaded cadastre."""
        return self._get("/parcels/at", lng=lng, lat=lat)


class _Favorites(_Resource):
    def list(self) -> Any:
        return self._get("/favorites")

    def add(self, place_id: int) -> Any:
        return self._c.request("PUT", f"/favorites/{int(place_id)}")

    def remove(self, place_id: int) -> Any:
        return self._c.request("DELETE", f"/favorites/{int(place_id)}")


class _Alerts(_Resource):
    def list(self) -> Any:
        return self._get("/alerts")

    def create(self, place_id: int, metric: str, direction: str, threshold_pct: float) -> Any:
        return self._c.request("POST", "/alerts", None, {"place_id": place_id, "metric": metric,
                                                         "direction": direction, "threshold_pct": threshold_pct})

    def delete(self, alert_id: str) -> Any:
        return self._c.request("DELETE", f"/alerts/{_seg(alert_id)}")


class _Exports(_Resource):
    """Scheduled exports arrive as signed links (email, Slack, webhook)."""

    def download_to_file(self, link_or_token: str, dest: str) -> Any:
        """Downloads a signed export link the way a script should: straight away (``download=1``), from this
        client's API host, without sending the API key (the link's token authorizes it). Returns the bytes
        written. Each download counts one export; an expired link raises ``MapDoveError`` with status 410
        (``link_expired``), a forged one 403 (``link_invalid``)."""
        return self._c._download("/exports/download", {"token": link_token(link_or_token), "download": 1}, dest,
                                 auth=False)

    def schedules(self) -> Any:
        """The workspace's scheduled exports (created in the app)."""
        return self._get("/exports/schedules")

    def send(self, schedule_id: str) -> Any:
        """Sends a fresh signed link of a scheduled export now, as an ``export.ready`` event to the workspace's
        channels and hooks (the schedule doesn't move): ``{channels}``. The key's member must be an owner or admin;
        2 per schedule and 6 per workspace per minute. Never retried."""
        return self._c.request("POST", f"/exports/schedules/{_seg(schedule_id)}/send")


class _Hooks(_Resource):
    """REST hooks: webhook subscriptions made with an API key (each is a webhook notification channel, so it
    counts towards the plan's ``notification_channels``). Not metered."""

    def list(self) -> Any:
        return self._get("/hooks")

    def create(self, url: str, events: Sequence[str], name: Optional[str] = None) -> Any:
        """Subscribes ``url`` (``https://``, public) to ``events``. The response's ``secret`` (``whsec_…``)
        signs ``X-MapDove-Signature`` and is shown only here."""
        body: Dict[str, Any] = {"url": url, "events": list(events)}
        if name is not None:
            body["name"] = name
        return self._c.request("POST", "/hooks", None, body)

    def delete(self, hook_id: str) -> Any:
        return self._c.request("DELETE", f"/hooks/{_seg(hook_id)}")

    def samples(self, event: str) -> Any:
        """Example events in the webhook body shape (``sample: true``), for setting a trigger up."""
        return self._get("/hooks/samples", event=event)


class _Agent(_Resource):
    """The Ask API: a plain-language question to MapDove's AI assistant, answered from MapDove's analyses (read
    tools only; it never changes anything). Pro, Business and Enterprise plans. Each ask uses one assistant message
    (given back when no answer comes out) plus the analyses its tools use, and no API call, so it is never retried."""

    def ask(self, question: str, *, conversation_id: Optional[str] = None, city: Optional[str] = None,
            locale: Optional[str] = None, timeout: float = 180.0) -> Any:
        """``{conversation_id, answer, stop_reason, tools, sources, usage, model_provider}``; ``answer`` is
        sanitized Markdown. Pass ``conversation_id`` to continue a conversation this key started. A turn can take
        up to 150 s, so the request waits up to ``timeout`` seconds (default 180)."""
        body: Dict[str, Any] = {"question": question, "stream": False}
        if conversation_id is not None:
            body["conversation_id"] = conversation_id
        if city is not None:
            body["city"] = city
        if locale is not None:
            body["locale"] = locale
        return self._c.request("POST", "/agent/ask", None, body, timeout=timeout)

    def delete_conversation(self, conversation_id: str) -> Any:
        """Deletes a conversation this key started (and everything in it)."""
        return self._c.request("DELETE", f"/agent/conversations/{_seg(conversation_id)}")


# ---------------------------------------------------------------- sync client

class MapDove(_Base):
    """Synchronous client.

    >>> md = MapDove(api_key="ms_live_…")
    >>> page = md.places.search("austin", category="coffee", limit=10)
    """

    def __init__(self, api_key: str, *, base_url: str = DEFAULT_BASE_URL, max_retries: int = 3,
                 timeout: float = 60.0, headers: Optional[Mapping[str, str]] = None,
                 http_client: Optional[httpx.Client] = None) -> None:
        super().__init__(api_key, base_url, max_retries, timeout, headers)
        self._http = http_client or httpx.Client(timeout=timeout)
        self._sleep = time.sleep

    def close(self) -> None:
        self._http.close()

    def __enter__(self) -> "MapDove":
        return self

    def __exit__(self, *exc: Any) -> None:
        self.close()

    def _send(self, method: str, path: str, params: Optional[Params], json_body: Any, stream: bool,
              auth: bool = True, timeout: Optional[float] = None) -> httpx.Response:
        url = self._base + path
        headers = {**self._headers, "accept": "*/*" if stream else "application/json"}
        if not auth:
            headers.pop("authorization", None)
        attempt = 0
        while True:
            try:
                req = self._http.build_request(method, url, params=_params(params), json=json_body, headers=headers,
                                               timeout=self._timeout if timeout is None else timeout)
                res = self._http.send(req, stream=stream)
            except httpx.TimeoutException as e:
                if method in _IDEMPOTENT and attempt < self._max_retries:
                    self._sleep(backoff(attempt)); attempt += 1; continue
                raise MapDoveError(0, "timeout", str(e) or "timed out") from e
            except httpx.TransportError as e:
                if method in _IDEMPOTENT and attempt < self._max_retries:
                    self._sleep(backoff(attempt)); attempt += 1; continue
                raise MapDoveError(0, "network_error", str(e)) from e
            if res.is_success:
                return res
            retry_after = parse_retry_after(res.headers.get("retry-after"))
            if self._retryable(method, res.status_code) and attempt < self._max_retries:
                res.close()
                self._sleep(backoff(attempt, retry_after)); attempt += 1; continue
            if stream:
                res.read()
            err = error_for(res.status_code, _body(res), res.headers.get("x-request-id"), retry_after)
            res.close()
            raise err

    def request(self, method: str, path: str, params: Optional[Params] = None, json_body: Any = None,
                timeout: Optional[float] = None) -> Any:
        """Any endpoint: ``md.request("GET", "/cities/austin")``. Returns parsed JSON (None for 204)."""
        res = self._send(method, path, params, json_body, False, timeout=timeout)
        return None if res.status_code == 204 or not res.content else res.json()

    def _paginate(self, params: Params) -> Iterator[Dict[str, Any]]:
        p = dict(params)
        limit = int(p.pop("limit", None) or 500)
        offset = int(p.pop("offset", None) or 0)
        while True:
            page = self.request("GET", "/places", {**p, "limit": limit, "offset": offset})
            items = page["items"]
            yield from items
            offset += len(items)
            if len(items) < limit or offset >= page["total"]:
                return

    def _csv(self, path: str, params: Params) -> Iterator[Dict[str, str]]:
        res = self._send("GET", path, params, None, True)
        try:
            yield from csv.DictReader(_lines(res.iter_lines()))
        finally:
            res.close()

    def _download(self, path: str, params: Params, dest: str, auth: bool = True) -> int:
        res = self._send("GET", path, params, None, True, auth)
        n = 0
        try:
            with open(dest, "wb") as f:
                for chunk in res.iter_bytes():
                    f.write(chunk)
                    n += len(chunk)
        finally:
            res.close()
        return n

    def _ndjson(self, path: str, params: Params) -> Iterator[Dict[str, Any]]:
        res = self._send("GET", path, params, None, True)
        try:
            for line in res.iter_lines():
                if line.strip():
                    yield json.loads(line)
        finally:
            res.close()


def _lines(it: Iterable[str]) -> Iterator[str]:
    for line in it:
        yield line + "\n"


# ---------------------------------------------------------------- async client

class AsyncMapDove(_Base):
    """asyncio client: the same resources as ``MapDove``; every method returns an awaitable (iterators are async).

    >>> async with AsyncMapDove(api_key="ms_live_…") as md:
    ...     page = await md.places.search("austin", category="coffee")
    """

    def __init__(self, api_key: str, *, base_url: str = DEFAULT_BASE_URL, max_retries: int = 3,
                 timeout: float = 60.0, headers: Optional[Mapping[str, str]] = None,
                 http_client: Optional[httpx.AsyncClient] = None) -> None:
        super().__init__(api_key, base_url, max_retries, timeout, headers)
        self._http = http_client or httpx.AsyncClient(timeout=timeout)
        self._sleep = asyncio.sleep

    async def aclose(self) -> None:
        await self._http.aclose()

    async def __aenter__(self) -> "AsyncMapDove":
        return self

    async def __aexit__(self, *exc: Any) -> None:
        await self.aclose()

    async def _send(self, method: str, path: str, params: Optional[Params], json_body: Any,
                    stream: bool, auth: bool = True, timeout: Optional[float] = None) -> httpx.Response:
        url = self._base + path
        headers = {**self._headers, "accept": "*/*" if stream else "application/json"}
        if not auth:
            headers.pop("authorization", None)
        attempt = 0
        while True:
            try:
                req = self._http.build_request(method, url, params=_params(params), json=json_body, headers=headers,
                                               timeout=self._timeout if timeout is None else timeout)
                res = await self._http.send(req, stream=stream)
            except httpx.TimeoutException as e:
                if method in _IDEMPOTENT and attempt < self._max_retries:
                    await self._sleep(backoff(attempt)); attempt += 1; continue
                raise MapDoveError(0, "timeout", str(e) or "timed out") from e
            except httpx.TransportError as e:
                if method in _IDEMPOTENT and attempt < self._max_retries:
                    await self._sleep(backoff(attempt)); attempt += 1; continue
                raise MapDoveError(0, "network_error", str(e)) from e
            if res.is_success:
                return res
            retry_after = parse_retry_after(res.headers.get("retry-after"))
            if self._retryable(method, res.status_code) and attempt < self._max_retries:
                await res.aclose()
                await self._sleep(backoff(attempt, retry_after)); attempt += 1; continue
            if stream:
                await res.aread()
            err = error_for(res.status_code, _body(res), res.headers.get("x-request-id"), retry_after)
            await res.aclose()
            raise err

    async def request(self, method: str, path: str, params: Optional[Params] = None, json_body: Any = None,
                      timeout: Optional[float] = None) -> Any:
        res = await self._send(method, path, params, json_body, False, timeout=timeout)
        return None if res.status_code == 204 or not res.content else res.json()

    async def _paginate(self, params: Params) -> AsyncIterator[Dict[str, Any]]:
        p = dict(params)
        limit = int(p.pop("limit", None) or 500)
        offset = int(p.pop("offset", None) or 0)
        while True:
            page = await self.request("GET", "/places", {**p, "limit": limit, "offset": offset})
            items = page["items"]
            for it in items:
                yield it
            offset += len(items)
            if len(items) < limit or offset >= page["total"]:
                return

    async def _csv(self, path: str, params: Params) -> AsyncIterator[Dict[str, str]]:
        res = await self._send("GET", path, params, None, True)
        try:
            header: Optional[List[str]] = None
            pending = ""
            async for line in res.aiter_lines():
                # a quoted field may span lines: wait until the quotes balance
                pending = pending + "\n" + line if pending else line
                if pending.count('"') % 2:
                    continue
                record, pending = pending, ""
                if not record:
                    continue
                fields = next(csv.reader([record]))
                if header is None:
                    header = fields
                    continue
                yield dict(zip(header, fields + [""] * (len(header) - len(fields))))
        finally:
            await res.aclose()

    async def _download(self, path: str, params: Params, dest: str, auth: bool = True) -> int:
        res = await self._send("GET", path, params, None, True, auth)
        n = 0
        try:
            with open(dest, "wb") as f:
                async for chunk in res.aiter_bytes():
                    f.write(chunk)
                    n += len(chunk)
        finally:
            await res.aclose()
        return n

    async def _ndjson(self, path: str, params: Params) -> AsyncIterator[Dict[str, Any]]:
        res = await self._send("GET", path, params, None, True)
        try:
            async for line in res.aiter_lines():
                if line.strip():
                    yield json.loads(line)
        finally:
            await res.aclose()


__all__ = ["MapDove", "AsyncMapDove", "DEFAULT_BASE_URL", "VERSION", "backoff", "link_token"]
