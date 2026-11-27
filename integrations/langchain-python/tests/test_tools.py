import json

import httpx
import pytest
from langchain_core.tools import BaseTool
from mapdove import AsyncMapDove, MapDove

from langchain_mapdove import (ALL_TOOLS, MapDoveHuffForecast, MapDoveListCities, MapDoveRankings, MapDoveSearchPlaces,
                               MapDoveSiteCheck, MapDoveToolkit, MapDoveTradeArea)
from langchain_mapdove._format import MAX_CHARS, compact

SITE_CHECK = {
    "verdict": "caution",
    "confidence": 0.62,
    "checks": [{"key": "nearby_visits", "value": 48210, "percentile": 71, "status": "good", "source": "modeled"},
               {"key": "zoning", "status": "not_covered"}],
    "site": {"lng": -97.74, "lat": 30.27, "geometry": {"type": "Point", "coordinates": [-97.74, 30.27]}},
}


def mock(routes):
    """A client whose transport answers from ``routes`` ({(method, path): json or callable}), recording requests."""
    calls = []

    def handle(request: httpx.Request) -> httpx.Response:
        calls.append(request)
        key = (request.method, request.url.path)
        if key not in routes:
            return httpx.Response(404, json={"error": {"code": "not_found", "message": f"no route {key}"}})
        r = routes[key]
        return r(request) if callable(r) else httpx.Response(200, json=r)

    return handle, calls


def sync_client(routes):
    handle, calls = mock(routes)
    return MapDove("ms_live_test", base_url="http://api.test", max_retries=0,
                   http_client=httpx.Client(transport=httpx.MockTransport(handle))), calls


def test_site_check_posts_the_body_and_labels_visits():
    c, calls = sync_client({("POST", "/api/v1/sdss/site-check"): SITE_CHECK})
    tool = MapDoveSiteCheck(client=c)
    out = tool.invoke({"category": "coffee", "city": "austin", "lng": -97.74, "lat": 30.27})
    assert json.loads(calls[0].content) == {"category": "coffee", "city": "austin", "lng": -97.74, "lat": 30.27}
    assert calls[0].headers["authorization"] == "Bearer ms_live_test"
    body, note = out.split("\n\n", 1)
    data = json.loads(body)
    assert data["verdict"] == "caution" and data["confidence"] == 0.62
    assert "geometry" not in data["site"], "map geometry is dropped"
    assert "modeled estimates" in note
    assert "sum of modeled visits" in note and "never foot traffic or a count of people" in note
    assert "never estimate them" in note


def test_search_and_rankings_send_query_params():
    c, calls = sync_client({
        ("GET", "/api/v1/places"): {"total": 1, "items": [{"id": 7, "name": "Cafe", "visits": 1200}]},
        ("GET", "/api/v1/rankings"): [{"id": 7, "rank_in_category": 1}],
    })
    out = MapDoveSearchPlaces(client=c).invoke({"city": "austin", "category": "coffee", "from_date": "2026-01-01"})
    q = dict(calls[0].url.params)
    assert q == {"city": "austin", "category": "coffee", "limit": "10", "from": "2026-01-01"}
    assert json.loads(out.split("\n\n")[0])["items"][0]["id"] == 7
    MapDoveRankings(client=c).invoke({"city": "austin", "category": "coffee", "limit": 5, "to_date": "2026-02-01"})
    assert dict(calls[1].url.params) == {"city": "austin", "category": "coffee", "limit": "5", "to": "2026-02-01"}


def test_trade_area_returns_the_summary_only():
    c, _ = sync_client({("GET", "/api/v1/places/7/trade-area"): {"summary": {"population": 51000}, "geojson": {"type": "FeatureCollection", "features": [1] * 50}}})
    out = MapDoveTradeArea(client=c).invoke({"place_id": 7})
    assert json.loads(out.split("\n\n")[0]) == {"population": 51000}


def test_list_cities_has_no_visit_note_and_drops_bbox():
    c, calls = sync_client({("GET", "/api/v1/cities"): [{"slug": "austin", "bbox": [1, 2, 3, 4]}]})
    out = MapDoveListCities(client=c).invoke({"q": "austin"})
    assert json.loads(out) == [{"slug": "austin"}]
    assert dict(calls[0].url.params) == {"q": "austin", "limit": "20"}


def test_api_errors_reach_the_model_as_the_answer():
    c, _ = sync_client({("POST", "/api/v1/sdss/huff"): lambda r: httpx.Response(402, json={"error": {"code": "plan_limit", "message": "Monthly analyses used up"}})})
    out = MapDoveHuffForecast(client=c).invoke({"city": "austin", "category": "coffee", "lng": -97.7, "lat": 30.3})
    assert out.startswith("MapDove error 402 plan_limit: Monthly analyses used up.")
    assert "monthly allowance" in out


async def test_async_client_is_used_for_ainvoke():
    handle, calls = mock({("POST", "/api/v1/sdss/site-check"): SITE_CHECK, ("GET", "/api/v1/places/7/trade-area"): {"summary": {"population": 1}}})
    ac = AsyncMapDove("ms_live_test", base_url="http://api.test", http_client=httpx.AsyncClient(transport=httpx.MockTransport(handle)))
    out = await MapDoveSiteCheck(async_client=ac).ainvoke({"category": "coffee", "place_id": 7})
    assert json.loads(out.split("\n\n")[0])["verdict"] == "caution"
    assert json.loads(calls[0].content) == {"category": "coffee", "place_id": 7}
    out = await MapDoveTradeArea(async_client=ac).ainvoke({"place_id": 7})
    assert json.loads(out.split("\n\n")[0]) == {"population": 1}


async def test_ainvoke_without_async_client_runs_sync():
    c, calls = sync_client({("POST", "/api/v1/sdss/site-check"): SITE_CHECK})
    out = await MapDoveSiteCheck(client=c).ainvoke({"category": "coffee", "place_id": 7})
    assert "caution" in out and len(calls) == 1


def test_toolkit(monkeypatch):
    monkeypatch.delenv("MAPDOVE_API_KEY", raising=False)
    with pytest.raises(ValueError):
        MapDoveToolkit().get_tools()
    monkeypatch.setenv("MAPDOVE_API_KEY", "ms_live_env")
    tools = MapDoveToolkit().get_tools()
    names = [t.name for t in tools]
    assert names == [
        "mapdove_list_cities", "mapdove_list_categories", "mapdove_search_places", "mapdove_place_insights",
        "mapdove_market_overview", "mapdove_rankings", "mapdove_trade_area", "mapdove_huff_forecast",
        "mapdove_site_check",
    ]
    assert tools[0].client is tools[-1].client, "one shared client"
    sub = MapDoveToolkit(include=["mapdove_list_cities", "mapdove_rankings"]).get_tools()
    assert [t.name for t in sub] == ["mapdove_list_cities", "mapdove_rankings"]
    with pytest.raises(ValueError, match="unknown"):
        MapDoveToolkit(include=["nope"]).get_tools()


def test_tool_definitions(monkeypatch):
    monkeypatch.setenv("MAPDOVE_API_KEY", "ms_live_env")
    for cls in ALL_TOOLS:
        t = cls()
        assert isinstance(t, BaseTool)
        assert t.name.startswith("mapdove_") and len(t.description) > 40
        schema = t.tool_call_schema.model_json_schema()
        assert schema["type"] == "object"
        if "visit" in t.description:
            assert "modeled" in t.description, t.name
        if t.name in ("mapdove_huff_forecast", "mapdove_site_check"):
            assert t.description.startswith("Uses one analysis.")
    # The key never shows up in the tool's serialized form.
    assert "ms_live_env" not in repr(MapDoveSiteCheck(api_key="ms_live_env").model_dump())


def test_no_key_anywhere_is_an_error(monkeypatch):
    monkeypatch.delenv("MAPDOVE_API_KEY", raising=False)
    with pytest.raises(ValueError, match="MAPDOVE_API_KEY"):
        MapDoveSiteCheck()


def test_compact_caps_large_results():
    big = {"items": [{"name": f"place {i}", "visits": i * 1.123456} for i in range(2000)], "weeks": list(range(100))}
    out = compact(big)
    assert len(json.dumps(out)) <= MAX_CHARS
    assert out["items"][-1]["omitted_items"] > 0
    assert out["weeks"][0]["kept"] == "most recent" and out["weeks"][-1] == 99


def test_coordinates_keep_their_precision():
    out = compact({"items": [{"lng": -122.419416, "lat": 37.774929, "visits_avg": 1234.5678}], "center": [151.209296, -33.86882]})
    assert out["items"][0]["lng"] == -122.419416 and out["items"][0]["lat"] == 37.774929
    assert out["center"] == [151.209296, -33.86882]
    assert out["items"][0]["visits_avg"] == 1234.6


def test_bad_arguments_go_back_to_the_model():
    c, calls = sync_client({})
    out = MapDoveSiteCheck(client=c).invoke({"category": "coffee", "city": "austin"})
    assert out.startswith("Invalid arguments for mapdove_site_check:") and "place_id, or city with lng and lat" in out
    out = MapDoveRankings(client=c).invoke({"city": "austin", "category": "coffee", "limit": 500})
    assert out.startswith("Invalid arguments for mapdove_rankings:") and "limit" in out
    assert calls == []


async def test_async_only_tool_refuses_sync_invoke(monkeypatch):
    monkeypatch.delenv("MAPDOVE_API_KEY", raising=False)
    ac = AsyncMapDove("ms_live_test", base_url="http://api.test")
    out = MapDoveSiteCheck(async_client=ac).invoke({"category": "coffee", "place_id": 7})
    assert "only an async client" in out


async def test_toolkit_with_only_one_kind_of_client(monkeypatch):
    monkeypatch.delenv("MAPDOVE_API_KEY", raising=False)
    handle, calls = mock({("POST", "/api/v1/sdss/site-check"): SITE_CHECK})
    ac = AsyncMapDove("ms_live_test", base_url="http://api.test", http_client=httpx.AsyncClient(transport=httpx.MockTransport(handle)))
    tools = {t.name: t for t in MapDoveToolkit(async_client=ac).get_tools()}
    assert "caution" in await tools["mapdove_site_check"].ainvoke({"category": "coffee", "place_id": 7})
    assert "only an async client" in tools["mapdove_site_check"].invoke({"category": "coffee", "place_id": 7})
    c, _ = sync_client({("POST", "/api/v1/sdss/site-check"): SITE_CHECK})
    sync_tools = {t.name: t for t in MapDoveToolkit(client=c).get_tools()}
    assert "caution" in sync_tools["mapdove_site_check"].invoke({"category": "coffee", "place_id": 7})
    assert "caution" in await sync_tools["mapdove_site_check"].ainvoke({"category": "coffee", "place_id": 7})


def test_error_text_keeps_the_message_and_ends_with_one_period():
    from mapdove import MapDoveError
    from langchain_mapdove._format import error_text
    assert error_text(MapDoveError(400, "bad_request", "radius_m must be 100..1000")) == "MapDove error 400 bad_request: radius_m must be 100..1000."
    assert error_text(MapDoveError(400, "bad_request", "Unknown city.")) == "MapDove error 400 bad_request: Unknown city."
    assert error_text(MapDoveError(402, "plan_limit", "Used up.")).startswith("MapDove error 402 plan_limit: Used up. The workspace")
