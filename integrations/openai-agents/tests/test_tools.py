import json

import httpx
import pytest
from agents import FunctionTool, HostedMCPTool
from agents.mcp import MCPServerStreamableHttp
from agents.strict_schema import ensure_strict_json_schema
from mapdove import AsyncMapDove, MapDove

from mapdove_openai_agents import (SITE_CHECK_NOTE, TOOL_NAMES, mapdove_hosted_mcp_tool, mapdove_mcp_server,
                                   mapdove_tools)

SITE_CHECK = {"verdict": "pass", "confidence": 0.71, "checks": [{"key": "nearby_visits", "value": 9100, "percentile": 12}],
              "site": {"geometry": {"type": "Point", "coordinates": [0, 0]}}}


def recorder(routes):
    calls = []

    def handle(request: httpx.Request) -> httpx.Response:
        calls.append(request)
        r = routes.get((request.method, request.url.path))
        if r is None:
            return httpx.Response(404, json={"error": {"code": "not_found", "message": "unknown city 'atlantis'"}})
        return r(request) if callable(r) else httpx.Response(200, json=r)

    return handle, calls


def async_client(routes):
    handle, calls = recorder(routes)
    return AsyncMapDove("ms_live_test", base_url="http://api.test", http_client=httpx.AsyncClient(transport=httpx.MockTransport(handle))), calls


def sync_client(routes):
    handle, calls = recorder(routes)
    return MapDove("ms_live_test", base_url="http://api.test", max_retries=0, http_client=httpx.Client(transport=httpx.MockTransport(handle))), calls


def by_name(tools):
    return {t.name: t for t in tools}


async def test_site_check_with_the_async_client():
    c, calls = async_client({("POST", "/api/v1/sdss/site-check"): SITE_CHECK})
    tool = by_name(mapdove_tools(c))["mapdove_site_check"]
    args = {"category": "coffee", "place_id": None, "city": "austin", "lng": -97.74, "lat": 30.27, "radius_m": None}
    out = await tool.on_invoke_tool(None, json.dumps(args))
    assert json.loads(calls[0].content) == {"category": "coffee", "city": "austin", "lng": -97.74, "lat": 30.27}
    assert calls[0].headers["authorization"] == "Bearer ms_live_test"
    body, note = out.split("\n\n", 1)
    assert json.loads(body)["verdict"] == "pass"
    assert "geometry" not in body
    assert note == SITE_CHECK_NOTE and "count of people" in note


async def test_sync_client_runs_off_the_loop_and_trade_area_is_summarized():
    c, calls = sync_client({("GET", "/api/v1/places/7/trade-area"): {"summary": {"population": 5}, "geojson": {}},
                            ("GET", "/api/v1/rankings"): [{"id": 7}]})
    tools = by_name(mapdove_tools(c))
    out = await tools["mapdove_trade_area"].on_invoke_tool(None, '{"place_id": 7}')
    assert json.loads(out.split("\n\n")[0]) == {"population": 5}
    await tools["mapdove_rankings"].on_invoke_tool(None, json.dumps({"city": "austin", "category": "gym", "limit": None, "from_date": "2026-01-01", "to_date": None}))
    assert dict(calls[1].url.params) == {"city": "austin", "category": "gym", "limit": "25", "from": "2026-01-01"}


async def test_bad_arguments_and_api_errors_are_answers():
    c, calls = async_client({})
    tools = by_name(mapdove_tools(c))
    out = await tools["mapdove_site_check"].on_invoke_tool(None, json.dumps({"category": "coffee", "city": "austin"}))
    assert out.startswith("Invalid arguments for mapdove_site_check: give place_id, or city with lng and lat")
    out = await tools["mapdove_search_places"].on_invoke_tool(None, json.dumps({"city": "austin", "limit": 99}))
    assert "limit must be between 1 and 25" in out
    assert calls == []
    out = await tools["mapdove_market_overview"].on_invoke_tool(None, json.dumps({"city": "atlantis"}))
    assert out.startswith("MapDove error 404 not_found: unknown city 'atlantis'")


def test_schemas_are_strict_and_complete():
    tools = mapdove_tools(api_key="ms_live_x")
    assert tuple(t.name for t in tools) == TOOL_NAMES
    for t in tools:
        assert isinstance(t, FunctionTool) and t.strict_json_schema
        s = t.params_json_schema
        assert s["additionalProperties"] is False
        assert sorted(s["required"]) == sorted(s["properties"])
        ensure_strict_json_schema(json.loads(json.dumps(s)))  # raises when the SDK would refuse it
        if "visit" in t.description:
            assert "modeled" in t.description, t.name
    assert by_name(tools)["mapdove_site_check"].description.startswith("Uses one analysis.")
    assert [t.name for t in mapdove_tools(api_key="k", include=["mapdove_rankings"])] == ["mapdove_rankings"]
    with pytest.raises(ValueError):
        mapdove_tools(api_key="k", include=["nope"])
    with pytest.raises(TypeError):
        mapdove_tools(client=object())


def test_needs_a_key(monkeypatch):
    monkeypatch.delenv("MAPDOVE_API_KEY", raising=False)
    with pytest.raises(ValueError):
        mapdove_tools()
    with pytest.raises(ValueError):
        mapdove_hosted_mcp_tool()
    monkeypatch.setenv("MAPDOVE_API_KEY", "ms_live_env")
    assert len(mapdove_tools()) == len(TOOL_NAMES)


def test_hosted_mcp_tool_and_server():
    t = mapdove_hosted_mcp_tool("ms_live_x", allowed_tools=["site_check", "list_cities"])
    assert isinstance(t, HostedMCPTool)
    cfg = t.tool_config
    assert cfg["type"] == "mcp" and cfg["server_url"] == "https://api.mapdove.com/mcp"
    assert cfg["headers"] == {"Authorization": "Bearer ms_live_x"}
    assert cfg["require_approval"] == "never" and cfg["allowed_tools"] == ["site_check", "list_cities"]
    s = mapdove_mcp_server("ms_live_x")
    assert isinstance(s, MCPServerStreamableHttp) and s.name == "mapdove"
    assert s.params["url"] == "https://api.mapdove.com/mcp"
    assert s.params["headers"]["Authorization"] == "Bearer ms_live_x"


def test_coordinates_keep_their_precision():
    from mapdove_openai_agents._format import compact
    out = compact({"places": [{"lng": 151.209296, "lat": -33.86882, "avg": 123.456}]})
    assert out["places"][0] == {"lng": 151.209296, "lat": -33.86882, "avg": 123.5}


def test_error_text_keeps_ranges():
    from mapdove import MapDoveError
    from mapdove_openai_agents._format import error_text
    assert error_text(MapDoveError(400, "bad_request", "limit is 1..25")) == "MapDove error 400 bad_request: limit is 1..25."
