import asyncio
import json

import httpx
import pytest

from mapdove import (AsyncMapDove, AuthenticationError, MapDove, MapDoveError, NotFoundError, PlanLimitError,
                     RateLimitError)
from mapdove._client import backoff, link_token
from mapdove._errors import parse_retry_after


def responder(responses):
    """A MockTransport handler answering from a list (callables or Responses), recording requests."""
    calls = []
    queue = list(responses)

    def handle(request: httpx.Request) -> httpx.Response:
        calls.append(request)
        nxt = queue.pop(0)
        return nxt(request) if callable(nxt) else nxt

    return handle, calls


def err(status, code, message="x", headers=None):
    return httpx.Response(status, json={"error": {"code": code, "message": message}}, headers=headers or {})


def sync_client(responses, max_retries=3):
    handle, calls = responder(responses)
    md = MapDove("ms_live_test", base_url="http://api.test/", max_retries=max_retries,
                 http_client=httpx.Client(transport=httpx.MockTransport(handle)))
    waits = []
    md._sleep = waits.append
    return md, calls, waits


def async_client(responses, max_retries=3):
    handle, calls = responder(responses)
    md = AsyncMapDove("ms_live_test", base_url="http://api.test", max_retries=max_retries,
                      http_client=httpx.AsyncClient(transport=httpx.MockTransport(handle)))
    waits = []

    async def sleep(s):
        waits.append(s)

    md._sleep = sleep
    return md, calls, waits


def test_bearer_key_and_query():
    md, calls, _ = sync_client([httpx.Response(200, json={"total": 0, "items": []})])
    md.places.search("austin", category="coffee", bbox=[-98, 30, -97, 31], neighborhoods=[1, 2], from_="2026-01-01")
    r = calls[0]
    assert r.url.path == "/api/v1/places"
    assert r.url.params["city"] == "austin"
    assert r.url.params["bbox"] == "-98,30,-97,31"
    assert r.url.params["neighborhoods"] == "1,2"
    assert r.url.params["from"] == "2026-01-01"
    assert "q" not in r.url.params
    assert r.headers["authorization"] == "Bearer ms_live_test"
    assert r.headers["user-agent"].startswith("mapdove-python/")


def test_path_segments_are_encoded():
    md, calls, _ = sync_client([httpx.Response(200, json={})])
    md.market.overview("a/b")
    assert calls[0].url.raw_path.decode().startswith("/api/v1/market/a%2Fb/overview")


def test_get_retries_on_503():
    md, calls, waits = sync_client([err(503, "unavailable"), httpx.Response(200, json=[{"slug": "austin"}])])
    assert md.cities.list()[0]["slug"] == "austin"
    assert len(calls) == 2 and len(waits) == 1


def test_post_is_never_retried():
    md, calls, _ = sync_client([err(500, "internal")])
    with pytest.raises(MapDoveError):
        md.analyses.huff(city="austin", category="coffee", lng=-97.7, lat=30.3)
    assert len(calls) == 1
    assert json.loads(calls[0].content) == {"city": "austin", "category": "coffee", "lng": -97.7, "lat": 30.3}


def test_plan_limit_is_not_retried():
    md, calls, _ = sync_client([err(402, "plan_limit", "Upgrade to Pro", {"x-request-id": "req-1"})])
    with pytest.raises(PlanLimitError) as e:
        md.places.get(1)
    assert e.value.status == 402 and e.value.code == "plan_limit" and e.value.request_id == "req-1"
    assert len(calls) == 1


def test_rate_limit_honours_retry_after():
    limited = lambda r: err(429, "rate_limited", headers={"retry-after": "2"})  # noqa: E731
    md, calls, waits = sync_client([limited, limited, limited], max_retries=2)
    with pytest.raises(RateLimitError) as e:
        md.cities.get("austin")
    assert e.value.retry_after == 2
    assert len(calls) == 3 and waits == [2, 2]


def test_auth_and_not_found():
    md, _, _ = sync_client([err(401, "unauthorized"), err(404, "not_found")])
    with pytest.raises(AuthenticationError):
        md.cities.list()
    with pytest.raises(NotFoundError):
        md.cities.get("x")


def test_network_error_retried_then_status_0():
    def boom(request):
        raise httpx.ConnectError("refused", request=request)

    md, calls, _ = sync_client([boom, boom], max_retries=1)
    with pytest.raises(MapDoveError) as e:
        md.categories.list()
    assert e.value.status == 0 and e.value.code == "network_error"
    assert len(calls) == 2


def test_204_is_none():
    md, calls, _ = sync_client([httpx.Response(204)])
    assert md.favorites.add(7) is None
    assert calls[0].method == "PUT"


def test_iterate_pages():
    md, calls, _ = sync_client([
        httpx.Response(200, json={"total": 3, "items": [{"id": 1}, {"id": 2}]}),
        httpx.Response(200, json={"total": 3, "items": [{"id": 3}]}),
    ])
    assert [p["id"] for p in md.places.iterate("austin", limit=2)] == [1, 2, 3]
    assert [c.url.params["offset"] for c in calls] == ["0", "2"]


CSV = 'id,name,category\n1,"Cafe, Two",coffee\n2,"Say ""hi""",qsr\n3,"two\nlines",grocery\n'
ROWS = [{"id": "1", "name": "Cafe, Two", "category": "coffee"},
        {"id": "2", "name": 'Say "hi"', "category": "qsr"},
        {"id": "3", "name": "two\nlines", "category": "grocery"}]


def test_market_export_rows_and_file(tmp_path):
    md, calls, _ = sync_client([httpx.Response(200, text=CSV), httpx.Response(200, text=CSV)])
    assert list(md.cities.export_rows("austin", dataset="places", from_="2026-01-01")) == ROWS
    assert calls[0].url.path == "/api/v1/cities/austin/export.csv"
    assert calls[0].url.params["dataset"] == "places" and calls[0].url.params["from"] == "2026-01-01"
    dest = tmp_path / "austin.csv"
    assert md.cities.export_to_file("austin", str(dest)) == len(CSV.encode())
    assert dest.read_text() == CSV


def test_export_error_raises_typed():
    md, _, _ = sync_client([err(402, "plan_limit")])
    with pytest.raises(PlanLimitError):
        list(md.cities.export_rows("austin"))


def test_async_client_same_behaviour():
    async def run():
        md, calls, waits = async_client([
            err(502, "unavailable"),
            httpx.Response(200, json={"total": 1, "items": [{"id": 9}]}),
            httpx.Response(200, text=CSV),
            err(402, "plan_limit"),
        ])
        ids = [p["id"] async for p in md.places.iterate("austin")]
        rows = [r async for r in md.cities.export_rows("austin")]
        with pytest.raises(PlanLimitError):
            await md.analyses.catchment(lng=1, lat=2, rings=[1], unit="km")
        await md.aclose()
        return ids, rows, waits, calls

    ids, rows, waits, calls = asyncio.run(run())
    assert ids == [9] and rows == ROWS and len(waits) == 1 and len(calls) == 4


def test_helpers():
    assert parse_retry_after("3") == 3
    assert parse_retry_after(None) is None
    assert parse_retry_after("Thu, 01 Jan 1970 00:00:10 GMT", now=4) == 6
    assert backoff(0, rnd=1) == 0.5
    assert backoff(10, rnd=1) == 30
    assert backoff(0, retry_after=5) == 5


def test_api_key_required():
    with pytest.raises(ValueError):
        MapDove("")


def test_journeys_affinity_origin_paths():
    md, calls, _ = sync_client([httpx.Response(200, json={}) for _ in range(5)])
    md.places.journeys(5, limit=3)
    md.places.affinity(5)
    md.places.visitor_origin(5)
    md.cities.visitor_origin("austin")
    md.brands.affinity("starbucks", city="austin", limit=4)
    assert [str(c.url).replace("http://api.test", "") for c in calls] == [
        "/api/v1/places/5/journeys?limit=3", "/api/v1/places/5/affinity", "/api/v1/places/5/visitor-origin",
        "/api/v1/cities/austin/visitor-origin", "/api/v1/brands/starbucks/affinity?city=austin&limit=4"]


ND = ('{"type":"Feature","geometry":{"type":"Point","coordinates":[1,2]},"properties":{"id":1}}\n'
      '{"type":"Feature","geometry":{"type":"Point","coordinates":[3,4]},"properties":{"id":2}}\n')


def test_ndjson_features_and_geojson_file(tmp_path):
    md, calls, _ = sync_client([httpx.Response(200, text=ND), httpx.Response(200, text='{"type":"FeatureCollection"}')])
    assert [f["properties"]["id"] for f in md.cities.export_features("austin", dataset="hexes")] == [1, 2]
    dest = tmp_path / "a.geojson"
    md.cities.export_to_file("austin", str(dest), format="geojson")
    assert json.loads(dest.read_text())["type"] == "FeatureCollection"
    assert [c.url.path for c in calls] == ["/api/v1/cities/austin/export.ndjson", "/api/v1/cities/austin/export.geojson"]
    with pytest.raises(ValueError):
        md.cities.export_to_file("austin", str(dest), format="xlsx")


def test_signed_link_download(tmp_path):
    md, calls, _ = sync_client([httpx.Response(200, text="id,name\n"), err(410, "link_expired")])
    dest = tmp_path / "x.csv"
    assert md.exports.download_to_file("https://evil.example/api/v1/exports/download?token=abc.def", str(dest)) == 8
    c = calls[0]
    assert c.url.host == "api.test" and c.url.path == "/api/v1/exports/download"
    assert c.url.params["token"] == "abc.def" and c.url.params["download"] == "1"
    assert "authorization" not in c.headers
    with pytest.raises(MapDoveError) as e:
        md.exports.download_to_file("abc.def", str(dest))
    assert e.value.status == 410 and e.value.code == "link_expired"


def test_link_token():
    assert link_token("  tok ") == "tok"
    assert link_token("https://api.mapdove.com/api/v1/exports/download?token=t1&x=2") == "t1"
    with pytest.raises(ValueError):
        link_token("https://api.mapdove.com/api/v1/places")
    with pytest.raises(ValueError):
        link_token("https://api.mapdove.com/api/v1/exports/download")


def test_async_new_endpoints(tmp_path):
    async def run():
        md, calls, _ = async_client([httpx.Response(200, text=ND), httpx.Response(200, json={"months": []}),
                                     httpx.Response(200, text="a\n")])
        feats = [f async for f in md.cities.export_features("austin")]
        trends = await md.public_trends()
        n = await md.exports.download_to_file("tok", str(tmp_path / "y.csv"))
        await md.aclose()
        return feats, trends, n, calls

    feats, trends, n, calls = asyncio.run(run())
    assert len(feats) == 2 and trends == {"months": []} and n == 2
    assert "authorization" not in calls[2].headers


def test_site_check_posts_once():
    md, calls, _ = sync_client([httpx.Response(200, json={"verdict": "proceed", "checks": []})])
    r = md.analyses.site_check(place_id=12, category="coffee")
    assert r["verdict"] == "proceed"
    assert len(calls) == 1
    assert calls[0].method == "POST" and calls[0].url.path == "/api/v1/sdss/site-check"
    assert json.loads(calls[0].content) == {"place_id": 12, "category": "coffee"}


def test_hooks_me_and_export_send():
    md, calls, _ = sync_client([
        httpx.Response(200, json={"workspace": {"name": "Acme"}}),
        httpx.Response(201, json={"id": "h1", "secret": "whsec_x"}),
        httpx.Response(200, json=[{"type": "export.ready", "sample": True}]),
        httpx.Response(204),
        httpx.Response(200, json=[{"id": "s1"}]),
        err(500, "internal"),
    ])
    assert md.me()["workspace"]["name"] == "Acme"
    assert md.hooks.create("https://hooks.example.com/1", ["export.ready"])["secret"] == "whsec_x"
    assert json.loads(calls[1].content) == {"url": "https://hooks.example.com/1", "events": ["export.ready"]}
    assert md.hooks.samples("export.ready")[0]["sample"] is True
    assert calls[2].url.params["event"] == "export.ready"
    md.hooks.delete("h1")
    assert calls[3].method == "DELETE" and calls[3].url.path == "/api/v1/hooks/h1"
    assert md.exports.schedules() == [{"id": "s1"}]
    with pytest.raises(MapDoveError):
        md.exports.send("s1")
    assert len(calls) == 6, "the POST is not retried"
    assert calls[5].url.path == "/api/v1/exports/schedules/s1/send"


ANSWER = {"conversation_id": "c1", "answer": "Cafe A leads.", "stop_reason": "end_turn",
          "tools": [{"id": "t1", "name": "rankings", "input": {}, "ok": True, "result_summary": []}],
          "sources": {"dataset": "open", "note": "n", "places": [7], "brands": [], "app_url": "https://app.mapdove.com"},
          "usage": {"messages_used": 1, "analyses_used": 0, "assistant_messages": {"used": 1, "limit": 300}},
          "model_provider": "deepinfra"}


def test_agent_ask_posts_once_with_a_long_timeout():
    md, calls, _ = sync_client([httpx.Response(200, json=ANSWER)])
    r = md.agent.ask("Top coffee in Austin?", city="austin", conversation_id="c0")
    assert r["answer"] == "Cafe A leads."
    req = calls[0]
    assert req.method == "POST" and req.url.path == "/api/v1/agent/ask"
    assert json.loads(req.content) == {"question": "Top coffee in Austin?", "stream": False, "conversation_id": "c0",
                                       "city": "austin"}
    assert req.extensions["timeout"]["read"] == 180.0
    # never retried: an ask uses an assistant message and its analyses
    for status, code in [(502, "upstream"), (429, "rate_limited"), (503, "unavailable")]:
        md, calls, waits = sync_client([err(status, code), httpx.Response(200, json=ANSWER)])
        with pytest.raises(MapDoveError):
            md.agent.ask("q")
        assert len(calls) == 1 and not waits


def test_agent_delete_conversation_and_async():
    md, calls, _ = sync_client([httpx.Response(204)])
    assert md.agent.delete_conversation("c 1") is None
    assert calls[0].method == "DELETE" and calls[0].url.raw_path.decode() == "/api/v1/agent/conversations/c%201"

    async def run():
        amd, acalls, _ = async_client([httpx.Response(200, json=ANSWER), err(502, "upstream")])
        r = await amd.agent.ask("q", locale="de", timeout=30)
        with pytest.raises(MapDoveError):
            await amd.agent.ask("again")
        await amd.aclose()
        return r, acalls

    r, acalls = asyncio.run(run())
    assert r["conversation_id"] == "c1" and len(acalls) == 2
    assert json.loads(acalls[0].content)["locale"] == "de"
    assert acalls[0].extensions["timeout"]["read"] == 30
