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
    monkeypatch.setattr("planner.providers.weather._backoff", lambda a: None)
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
