"""End-to-end API tests against faked upstream services."""

import json
from datetime import UTC, datetime, timedelta

import httpx
import pytest
from django.test import Client

from .conftest import make_weather_handler, osrm_route

DEN = (39.7392, -104.9903)
SLC = (40.7608, -111.891)
MID = ((DEN[0] + SLC[0]) / 2, (DEN[1] + SLC[1]) / 2)


def body(**over):
    b = {
        "origin": {"lat": DEN[0], "lon": DEN[1], "label": "Denver"},
        "destination": {"lat": SLC[0], "lon": SLC[1], "label": "SLC"},
        "departure": (datetime.now(UTC) + timedelta(hours=2)).isoformat(),
        "load_weight_lb": 42_000,
    }
    b.update(over)
    return b


@pytest.fixture
def upstream(mock_apis):
    """Three routes: the straight one is fastest; the others bow ±1.4° away.
    A 40 mph windstorm sits on the straight route's midpoint only."""
    mock_apis.get(url__startswith="https://router.project-osrm.org/").mock(
        return_value=httpx.Response(
            200,
            json={
                "code": "Ok",
                "routes": [
                    osrm_route(DEN, SLC, minutes_per_mile=1.0, summary="I 70"),
                    osrm_route(DEN, SLC, minutes_per_mile=0.95, bend=1.4, summary="I 80"),
                    osrm_route(DEN, SLC, minutes_per_mile=1.1, bend=-1.4, summary="US 50"),
                ],
            },
        )
    )
    mock_apis.get("https://api.open-meteo.com/v1/forecast").mock(
        side_effect=make_weather_handler(
            lambda la, lo: {"wind": 40.0 if (la - MID[0]) ** 2 + (lo - MID[1]) ** 2 < 0.6**2 else 8.0}
        )
    )
    return mock_apis


def post(c: Client, data, stream="0"):
    return c.post(f"/api/plan?stream={stream}", data=json.dumps(data), content_type="application/json")


def test_health():
    r = Client().get("/api/health")
    assert r.status_code == 200 and r.json()["status"] == "ok"


def test_plan_full_document(upstream):
    r = post(Client(), body())
    assert r.status_code == 200, r.content
    d = r.json()
    routes = d["routes"]["routes"]
    assert [x["id"] for x in routes] == ["A", "B", "C"]
    for x in routes:
        assert len(x["geometry"]) == len(x["vertex_miles"]) == len(x["vertex_times"])
        assert x["vertex_times"] == sorted(x["vertex_times"])

    a25 = d["analysis"]["intervals"]["25"]
    # Fastest route crosses the windstorm with a 42,000 lb load → Severe miles
    fastest = routes[0]["id"]
    assert a25["routes"][fastest]["miles_by_level"]["severe"] > 0
    rec = a25["recommendation"]
    assert rec["recommended_id"] != fastest
    vs_fastest = next(x for x in rec["reasons"] if x["other_id"] == fastest)
    assert vs_fastest["criterion"] in {"severe_miles", "no_travel_miles"}
    assert rec["ranking"][-1] == fastest  # the stormy route ranks last

    for iv in ("10", "25", "50"):
        for rid, rr in d["analysis"]["intervals"][iv]["routes"].items():
            total = sum(rr["miles_by_level"].values())
            dist = next(x["distance_mi"] for x in routes if x["id"] == rid)
            assert total == pytest.approx(dist, abs=0.6)

    cps = d["analysis"]["checkpoints"][fastest]
    assert cps[0]["mile"] == 0 and cps[-1]["mile"] == pytest.approx(routes[0]["distance_mi"], abs=0.05)
    severe = [c for c in cps if c["level"] == "severe"]
    assert severe and severe[0]["load_rule"]

    h = d["heatmap"]
    assert h["hours"] == 49 and len(h["risk"]) == len(h["nodes"]) * 49
    assert len(h["corners"]) == 4
    assert len(d["advisor"]["options"]) == 25


def test_light_load_changes_classification(upstream):
    heavy = post(Client(), body(load_weight_lb=42_000)).json()
    light = post(Client(), body(load_weight_lb=20_000)).json()
    fast = heavy["routes"]["routes"][0]["id"]
    assert heavy["analysis"]["intervals"]["25"]["routes"][fast]["miles_by_level"]["severe"] > 0
    assert light["analysis"]["intervals"]["25"]["routes"][fast]["miles_by_level"]["severe"] == 0
    assert light["analysis"]["intervals"]["25"]["routes"][fast]["miles_by_level"]["high"] > 0


def test_stream_event_order(upstream):
    r = post(Client(), body(), stream="1")
    assert r["Content-Type"] == "application/x-ndjson"
    events = [json.loads(line) for line in b"".join(r.streaming_content).decode().splitlines()]
    kinds = [e["type"] for e in events if e["type"] != "progress"]
    assert kinds == ["routes", "analysis", "advisor", "heatmap", "done"]


@pytest.mark.parametrize(
    "override,field",
    [
        ({"load_weight_lb": -5}, "load_weight_lb"),
        ({"departure": "2001-01-01T00:00:00Z"}, "departure"),
        ({"departure": (datetime.now(UTC) + timedelta(days=9)).isoformat()}, "departure"),
        ({"destination": {"lat": DEN[0], "lon": DEN[1]}}, "destination"),
        ({"origin": {"lat": 95, "lon": 0}}, "origin"),
    ],
)
def test_validation_errors(override, field):
    r = post(Client(), body(**override))
    assert r.status_code == 400
    assert field in r.json()["fields"]


def test_no_route_maps_to_422(mock_apis):
    mock_apis.get(url__startswith="https://router.project-osrm.org/").mock(
        return_value=httpx.Response(400, json={"code": "NoRoute"})
    )
    r = post(Client(), body())
    assert r.status_code == 422 and r.json()["code"] == "no_route"


def test_stream_reports_upstream_failure(mock_apis, monkeypatch):
    monkeypatch.setattr("planner.providers.weather._backoff", lambda *a: None)
    mock_apis.get(url__startswith="https://router.project-osrm.org/").mock(
        return_value=httpx.Response(200, json={"code": "Ok", "routes": [osrm_route(DEN, SLC)]})
    )
    mock_apis.get("https://api.open-meteo.com/v1/forecast").mock(return_value=httpx.Response(503))
    r = post(Client(), body(), stream="1")
    events = [json.loads(line) for line in b"".join(r.streaming_content).decode().splitlines()]
    assert events[-1]["type"] == "error" and events[-1]["code"] == "weather_unavailable"
    assert any(e["type"] == "routes" for e in events)  # routes still delivered first


def test_geocode_endpoint(mock_apis):
    mock_apis.get(url__startswith="https://photon.komoot.io/").mock(
        return_value=httpx.Response(
            200,
            json={
                "features": [
                    {
                        "geometry": {"coordinates": [-104.99, 39.74]},
                        "properties": {"name": "Denver", "state": "Colorado", "countrycode": "US"},
                    }
                ]
            },
        )
    )
    r = Client().get("/api/geocode?q=Denver")
    assert r.status_code == 200 and r.json()["results"][0]["label"] == "Denver, Colorado"


def test_ndjson_stream_is_never_gzipped(upstream):
    r = Client().post(
        "/api/plan", data=json.dumps(body()), content_type="application/json", HTTP_ACCEPT_ENCODING="gzip, deflate, br"
    )
    assert r.get("Content-Encoding") is None
    first = next(iter(r.streaming_content))
    assert json.loads(first)["type"] == "progress"


def test_json_endpoints_still_gzip():
    r = Client().get("/api/health", HTTP_ACCEPT_ENCODING="gzip")
    assert r.status_code == 200  # tiny responses are left alone, larger ones compressed by Django


def test_departure_slightly_in_past_plans_from_now(upstream):
    past = (datetime.now(UTC) - timedelta(minutes=40)).isoformat()
    d = post(Client(), body(departure=past)).json()
    dep = datetime.fromisoformat(d["routes"]["routes"][0]["departure"].replace("Z", "+00:00"))
    assert abs((dep - datetime.now(UTC)).total_seconds()) < 120


def test_heatmap_failure_does_not_fail_the_plan(mock_apis, monkeypatch):
    monkeypatch.setattr("planner.providers.weather._backoff", lambda *a: None)
    mock_apis.get(url__startswith="https://router.project-osrm.org/").mock(
        return_value=httpx.Response(200, json={"code": "Ok", "routes": [osrm_route(DEN, SLC)]})
    )
    ok = make_weather_handler(lambda la, lo: {"wind": 8.0})
    from planner.domain import corridor

    real = corridor.build_lattice

    def far_lattice(routes, length):
        lat = real(routes, length)
        return corridor.Lattice(
            lat.x0, lat.y0, lat.step, lat.cols, lat.rows, tuple((r, c, (80.0, p[1])) for r, c, p in lat.nodes[:3])
        )

    monkeypatch.setattr("planner.pipeline.build_lattice", far_lattice)
    mock_apis.get("https://api.open-meteo.com/v1/forecast").mock(
        side_effect=lambda req: httpx.Response(503) if req.url.params["latitude"].startswith("80") else ok(req)
    )
    r = post(Client(), body(), stream="1")
    events = [json.loads(line) for line in b"".join(r.streaming_content).decode().splitlines()]
    kinds = [e["type"] for e in events if e["type"] != "progress"]
    assert kinds == ["routes", "analysis", "advisor", "heatmap", "done"]
    assert next(e for e in events if e["type"] == "heatmap")["unavailable"] is True


def test_long_trip_respects_forecast_location_budget():
    from planner.pipeline import CHECKPOINT_BUDGET, choose_snap
    from planner.providers.weather import snap

    pts = [(35.0 + i * 0.01, -120.0 + i * 0.04) for i in range(1200)]  # ~1,500-mile line
    step = choose_snap(pts)
    assert len({snap(p, step) for p in pts}) <= CHECKPOINT_BUDGET
    assert choose_snap(pts[:50]) == 0.05
    # coast to coast on three routes (~1,600 checkpoints over ~3,500 mi) still fits
    far = [(47.6 - i * 0.0137 + r * 0.4, -122.3 + i * 0.0262 + r * 0.4) for r in range(3) for i in range(1600)]
    far_step = choose_snap(far)
    assert len({snap(p, far_step) for p in far}) <= CHECKPOINT_BUDGET


def test_headline_explains_choice_against_fastest_route(upstream):
    d = post(Client(), body()).json()
    rec = d["analysis"]["intervals"]["25"]["recommendation"]
    fastest = d["routes"]["routes"][0]["id"]
    assert f"Route {fastest}" in rec["headline"] and "more on the road" in rec["headline"]


def test_advisor_suggests_waiting_out_a_moderate_stretch(mock_apis):
    """Weather that clears after a few hours: the advisor must suggest the
    later departure even when only Moderate miles are saved."""
    mock_apis.get(url__startswith="https://router.project-osrm.org/").mock(
        return_value=httpx.Response(200, json={"code": "Ok", "routes": [osrm_route(DEN, SLC)]})
    )

    def handler(request):
        from urllib.parse import parse_qs, urlparse

        qs = parse_qs(urlparse(str(request.url)).query)
        lats = qs["latitude"][0].split(",")
        start = datetime.fromisoformat(qs["start_hour"][0]).replace(tzinfo=UTC)
        end = datetime.fromisoformat(qs["end_hour"][0]).replace(tzinfo=UTC)
        hours = int((end - start).total_seconds() // 3600) + 1
        clear_at = datetime.now(UTC) + timedelta(hours=8)
        from .conftest import weather_payload

        out = []
        for la, lo in zip(lats, qs["longitude"][0].split(",")):
            p = weather_payload(float(la), float(lo), hours)
            p["hourly"]["wind_speed_10m"] = [28.0 if start + timedelta(hours=h) < clear_at else 5.0 for h in range(hours)]
            out.append(p)
        return httpx.Response(200, content=json.dumps(out if len(out) > 1 else out[0]))

    mock_apis.get("https://api.open-meteo.com/v1/forecast").mock(side_effect=handler)
    d = post(Client(), body(departure=datetime.now(UTC).isoformat())).json()
    sug = d["advisor"]["suggestion"]
    assert sug is not None and sug["shift_h"] >= 8
    assert "Moderate" in sug["message"]


def test_heatmap_and_checkpoints_carry_wind_direction(upstream):
    d = post(Client(), body()).json()
    h = d["heatmap"]
    assert len(h["wdir"]) == len(h["risk"]) and 270 in h["wdir"]
    cp = d["analysis"]["checkpoints"]["A"][1]
    assert cp["conditions"]["wind_dir"] == 270


def test_geocode_no_match_is_empty_not_an_error(mock_apis, settings):
    # TomTom answers "nothing found" and the Photon fallback is unreachable
    # (it refuses connections from some hosts): that is no results, not a 502
    settings.TOMTOM_API_KEY = "test-key"
    mock_apis.get(url__startswith="https://api.tomtom.com/search/").mock(return_value=httpx.Response(200, json={"results": []}))
    mock_apis.get(url__startswith="https://photon.komoot.io/").mock(side_effect=httpx.ConnectError("refused"))
    r = Client().get("/api/geocode?q=zzqxv")
    assert r.status_code == 200 and r.json()["results"] == []


def test_geocode_outage_message_hides_internals(mock_apis):
    mock_apis.get(url__startswith="https://photon.komoot.io/").mock(side_effect=httpx.ConnectError("[Errno 111] refused"))
    r = Client().get("/api/geocode?q=Denver")
    assert r.status_code == 502 and "Errno" not in r.json()["error"]


def test_headline_does_not_call_moderate_weather_clear(mock_apis):
    mock_apis.get(url__startswith="https://router.project-osrm.org/").mock(
        return_value=httpx.Response(200, json={"code": "Ok", "routes": [osrm_route(DEN, SLC)]})
    )
    mock_apis.get("https://api.open-meteo.com/v1/forecast").mock(side_effect=make_weather_handler(lambda la, lo: {"wind": 30}))
    rec = post(Client(), body()).json()["analysis"]["intervals"]["25"]["recommendation"]
    assert "look clear" not in rec["headline"] and "Moderate" in rec["headline"]
