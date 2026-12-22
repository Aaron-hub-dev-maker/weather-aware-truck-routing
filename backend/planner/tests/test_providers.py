from datetime import UTC, datetime, timedelta

import httpx
import pytest

from planner.domain.models import Place
from planner.providers import geocoding
from planner.providers.errors import NoRouteError, ProviderError
from planner.providers.routing import OsrmRouting, TomTomRouting, get_routes, similarity
from planner.providers.weather import HourlySeries, OpenMeteoClient, snap, window_for

from .conftest import make_weather_handler, osrm_route

DEN = Place(39.7392, -104.9903, "Denver")
SLC = Place(40.7608, -111.891, "Salt Lake City")
DEP = datetime(2026, 12, 22, 15, 30, tzinfo=UTC)


# ---------------------------------------------------------------- weather
def test_series_interpolates_between_hours():
    s = HourlySeries(DEP.replace(minute=0), (10, 20), (14, 28), (0.0, 0.2), (0, 0), (30, 32), (3, 61))
    c = s.at(DEP.replace(minute=30))
    assert c.wind_mph == 15 and c.rain_in_hr == 0.1 and c.weather_code == 61
    assert s.at(DEP - timedelta(hours=2)) is None
    assert s.at(DEP + timedelta(hours=3)) is None


def test_window_is_day_aligned_and_covers_need():
    start, hours = window_for(DEP, 48)
    assert start == datetime(2026, 12, 22, tzinfo=UTC)
    assert start + timedelta(hours=hours) >= DEP + timedelta(hours=48)
    assert hours % 24 == 0


def test_snap_is_stable():
    assert snap((39.7392, -104.9903)) == (39.75, -105.0)


def test_weather_batches_and_caches(mock_apis):
    route = mock_apis.get("https://api.open-meteo.com/v1/forecast").mock(
        side_effect=make_weather_handler(lambda la, lo: {"wind": 30})
    )
    client = OpenMeteoClient(httpx.Client())
    pts = [(39.0 + i * 0.05, -105.0) for i in range(150)]
    start, hours = window_for(DEP, 24)
    out = client.fetch(pts, start, hours)
    assert len(out) == 150 and route.call_count == 3  # 50 + 50 + 50
    assert out[pts[0]].wind[0] == 30
    client.fetch(pts, start, hours)
    assert route.call_count == 3  # fully cached


def test_weather_sums_rain_and_showers(mock_apis):
    def handler(request):
        import json

        from .conftest import weather_payload

        p = weather_payload(39, -105, 48)
        p["hourly"]["rain"] = [0.1] * 48
        p["hourly"]["showers"] = [0.2] * 48
        return httpx.Response(200, content=json.dumps(p))

    mock_apis.get("https://api.open-meteo.com/v1/forecast").mock(side_effect=handler)
    start, hours = window_for(DEP, 24)
    s = OpenMeteoClient(httpx.Client()).fetch([(39.0, -105.0)], start, hours)[(39.0, -105.0)]
    assert s.rain[0] == pytest.approx(0.3)


def test_weather_error_is_typed(mock_apis, monkeypatch):
    monkeypatch.setattr("planner.providers.weather._backoff", lambda *a: None)
    mock_apis.get("https://api.open-meteo.com/v1/forecast").mock(return_value=httpx.Response(429))
    start, hours = window_for(DEP, 24)
    with pytest.raises(ProviderError):
        OpenMeteoClient(httpx.Client()).fetch([(39.0, -105.0)], start, hours)


# ---------------------------------------------------------------- OSRM
def _osrm_ok(*routes):
    return httpx.Response(200, json={"code": "Ok", "routes": list(routes)})


def test_osrm_parses_and_caps_truck_speed(mock_apis):
    mock_apis.get(url__startswith="https://router.project-osrm.org/route/v1/driving/").mock(
        return_value=_osrm_ok(osrm_route(DEN.latlon, SLC.latlon, minutes_per_mile=0.75))  # 80 mph
    )
    [r] = OsrmRouting(httpx.Client()).routes(DEN, SLC, 30000, DEP)
    mph = (r.distance_m / 1609.344) / (r.drive_s / 3600)
    assert mph == pytest.approx(65, rel=0.01)
    assert r.roads == ["I-70", "US-6"]


def test_osrm_no_route(mock_apis):
    mock_apis.get(url__startswith="https://router.project-osrm.org/").mock(
        return_value=httpx.Response(400, json={"code": "NoRoute"})
    )
    with pytest.raises(NoRouteError):
        OsrmRouting(httpx.Client()).routes(DEN, SLC, 30000, DEP)


def test_get_routes_generates_third_alternative(mock_apis):
    calls = {"n": 0}

    def handler(request):
        calls["n"] += 1
        path = request.url.path
        if path.count(";") == 1:  # origin;destination → two near-identical-length options
            return _osrm_ok(osrm_route(DEN.latlon, SLC.latlon), osrm_route(DEN.latlon, SLC.latlon, bend=1.2, summary="I 80"))
        return _osrm_ok(osrm_route(DEN.latlon, SLC.latlon, bend=-1.0, minutes_per_mile=1.05, summary="US 40"))

    mock_apis.get(url__startswith="https://router.project-osrm.org/").mock(side_effect=handler)
    routes, meta = get_routes(httpx.Client(), DEN, SLC, 30000, DEP)
    assert [r.id for r in routes] == ["A", "B", "C"]
    assert meta["provider"] == "osrm"
    assert sum(r.is_generated_alternative for r in routes) == 1
    assert routes[0].drive_s <= routes[1].drive_s <= routes[2].drive_s
    for a in routes:
        for b in routes:
            if a is not b:
                assert similarity(a, b) < 0.8


def test_duplicate_alternatives_are_dropped(mock_apis):
    same = osrm_route(DEN.latlon, SLC.latlon)
    mock_apis.get(url__startswith="https://router.project-osrm.org/").mock(return_value=_osrm_ok(same, same))
    routes, _ = get_routes(httpx.Client(), DEN, SLC, 30000, DEP)
    assert len(routes) == 1


# ---------------------------------------------------------------- TomTom
def _tomtom_route(length_m=600_000, time_s=32_000, roads=("I-80", "I-25")):
    pts = [
        {"latitude": DEN.lat + (SLC.lat - DEN.lat) * i / 50, "longitude": DEN.lon + (SLC.lon - DEN.lon) * i / 50}
        for i in range(51)
    ]
    instr = [
        {"routeOffsetInMeters": 0, "travelTimeInSeconds": 0, "roadNumbers": [roads[1]]},
        {"routeOffsetInMeters": length_m * 0.2, "travelTimeInSeconds": time_s * 0.3, "roadNumbers": [roads[0]]},
        {"routeOffsetInMeters": length_m, "travelTimeInSeconds": time_s},
    ]
    return {
        "summary": {"lengthInMeters": length_m, "travelTimeInSeconds": time_s, "trafficDelayInSeconds": 120},
        "legs": [{"points": pts}],
        "guidance": {"instructions": instr},
    }


def test_tomtom_truck_params_and_parsing(mock_apis, settings):
    route = mock_apis.get(url__startswith="https://api.tomtom.com/routing/1/calculateRoute/").mock(
        return_value=httpx.Response(200, json={"routes": [_tomtom_route()]})
    )
    future = datetime.now(UTC) + timedelta(hours=3)
    [r] = TomTomRouting(httpx.Client(), "k").routes(DEN, SLC, 40_000, future)
    q = route.calls[0].request.url.params
    assert q["travelMode"] == "truck" and q["vehicleCommercial"] == "true"
    assert int(q["vehicleWeight"]) == int((40_000 + 35_000) * 0.45359237)
    assert "departAt" in q
    assert r.roads == ["I-25", "I-80"]  # ordered by first appearance
    assert r.drive_s == pytest.approx(32_000)
    assert r.drive_time_at(r.distance_m * 0.2) == pytest.approx(32_000 * 0.3, rel=0.01)
    assert r.traffic_delay_s == 120


def test_tomtom_failure_falls_back_to_osrm(mock_apis, settings):
    settings.TOMTOM_API_KEY = "bad"
    mock_apis.get(url__startswith="https://api.tomtom.com/").mock(return_value=httpx.Response(403))
    mock_apis.get(url__startswith="https://router.project-osrm.org/").mock(
        return_value=_osrm_ok(
            osrm_route(DEN.latlon, SLC.latlon),
            osrm_route(DEN.latlon, SLC.latlon, bend=1.0),
            osrm_route(DEN.latlon, SLC.latlon, bend=-1.0),
        )
    )
    routes, meta = get_routes(httpx.Client(), DEN, SLC, 30000, DEP)
    assert meta["provider"] == "osrm" and "rejected" in meta["fallback_reason"]
    assert len(routes) == 3


# ---------------------------------------------------------------- geocoding
def test_photon_geocoding_formats_labels(mock_apis):
    mock_apis.get(url__startswith="https://photon.komoot.io/api/").mock(
        return_value=httpx.Response(
            200,
            json={
                "features": [
                    {
                        "geometry": {"coordinates": [-104.99, 39.74]},
                        "properties": {"name": "Denver", "state": "Colorado", "countrycode": "US", "osm_value": "city"},
                    },
                    {
                        "geometry": {"coordinates": [-104.99, 39.74]},
                        "properties": {"name": "Denver", "state": "Colorado", "countrycode": "US"},
                    },
                    {
                        "geometry": {"coordinates": [-114.07, 51.04]},
                        "properties": {"name": "Calgary", "state": "Alberta", "countrycode": "CA"},
                    },
                ]
            },
        )
    )
    out = geocoding.search(httpx.Client(), "den")
    assert [r["label"] for r in out] == ["Denver, Colorado", "Calgary, Alberta, CA"]


def test_geocoding_ignores_tiny_queries():
    assert geocoding.search(httpx.Client(), "a") == []


# ---------------------------------------------------------------- review regressions
def test_missing_values_are_unknown_not_safe():
    from planner.providers.weather import parse_location

    p = {"hourly": {"wind_speed_10m": [None, 10], "rain": [0, 0], "snowfall": [0, 0], "weather_code": [None, 3]}}
    s = parse_location(p, DEP.replace(minute=0), 2)
    assert s.at(DEP.replace(minute=0)) is None  # null wind → unknown
    assert s.at(DEP.replace(minute=0) + timedelta(hours=1)).wind_mph == 10


def test_partial_chunk_failure_keeps_and_caches_the_rest(mock_apis, monkeypatch):
    monkeypatch.setattr("planner.providers.weather._backoff", lambda *a: None)
    ok = make_weather_handler(lambda la, lo: {"wind": 12})

    def handler(request):
        lats = request.url.params["latitude"].split(",")
        return httpx.Response(429) if float(lats[0]) >= 50 else ok(request)

    mock_apis.get("https://api.open-meteo.com/v1/forecast").mock(side_effect=handler)
    pts = [(40.0 + i * 0.01, -100.0) for i in range(100)] + [(50.0 + i * 0.01, -100.0) for i in range(100)]
    start, hours = window_for(DEP, 24)
    client = OpenMeteoClient(httpx.Client())
    out = client.fetch(pts, start, hours)
    assert len(out) == 100 and pts[0] in out and pts[150] not in out
    # the good chunk was cached: a second call only retries the failed one
    calls_before = mock_apis.calls.call_count
    client.fetch(pts[:100], start, hours)
    assert mock_apis.calls.call_count == calls_before


def test_retry_after_is_honoured(mock_apis, monkeypatch):
    waits = []
    monkeypatch.setattr("planner.providers.weather.time.sleep", lambda s: waits.append(s))
    route = mock_apis.get("https://api.open-meteo.com/v1/forecast").mock(
        side_effect=[httpx.Response(429, headers={"Retry-After": "2"}), make_weather_handler(lambda la, lo: {})]
    )
    start, hours = window_for(DEP, 24)
    OpenMeteoClient(httpx.Client()).fetch([(39.0, -105.0)], start, hours)
    assert waits == [2.0] and route.call_count == 2


def test_short_trips_still_get_distinct_alternatives():
    from planner.domain.geo import haversine_m
    from planner.providers.routing import MIN_VIA_OFFSET_M, via_candidates

    a, b = Place(39.74, -104.99), Place(39.76, -104.95)  # ~4 km apart
    base = OsrmRouting._parse(osrm_route(a.latlon, b.latlon, n=20), generated=False)
    vias = via_candidates(base, a, b)
    mid = base.point_at(base.distance_m / 2)
    assert min(haversine_m(mid, v) for v in vias[:4]) >= MIN_VIA_OFFSET_M * 0.99


def test_daily_quota_fails_over_to_relay_and_remembers(mock_apis, monkeypatch):
    monkeypatch.setattr("planner.providers.weather._backoff", lambda *a: None)
    direct = mock_apis.get("https://api.open-meteo.com/v1/forecast").mock(
        return_value=httpx.Response(429, json={"error": True, "reason": "Daily API request limit exceeded."})
    )
    relay = mock_apis.get("https://relay.example/api/forecast").mock(
        side_effect=make_weather_handler(lambda la, lo: {"wind": 30})
    )
    client = OpenMeteoClient(httpx.Client(), ["https://api.open-meteo.com/v1/forecast", "https://relay.example/api/forecast"])
    start, hours = window_for(DEP, 24)
    out = client.fetch([(39.0, -105.0)], start, hours)
    assert out[(39.0, -105.0)].wind[0] == 30
    assert direct.call_count == 1 and relay.call_count == 1  # no pointless retries of a daily limit
    client.fetch([(41.0, -105.0)], start, hours)
    assert direct.call_count == 1 and relay.call_count == 2  # exhausted source skipped next time


def test_wind_direction_interpolates_as_a_vector():
    s = HourlySeries(DEP.replace(minute=0), (10, 10), (14, 14), (0, 0), (0, 0), (30, 30), (3, 3), wdir=(350.0, 10.0))
    c = s.at(DEP.replace(minute=30))
    assert c.wind_dir_deg == pytest.approx(0, abs=0.5) or c.wind_dir_deg == pytest.approx(360, abs=0.5)


def test_minutely_limit_fails_over_at_once_and_last_source_retries(mock_apis, monkeypatch):
    waits = []
    monkeypatch.setattr("planner.providers.weather._backoff", lambda *a: waits.append(a))
    limited = httpx.Response(
        429, json={"error": True, "reason": "Minutely API request limit exceeded. Please try again in one minute."}
    )
    direct = mock_apis.get("https://api.open-meteo.com/v1/forecast").mock(return_value=limited)
    relay = mock_apis.get("https://relay.example/api/forecast").mock(
        side_effect=[
            limited,
            make_weather_handler(lambda la, lo: {"wind": 12}),
            make_weather_handler(lambda la, lo: {"wind": 12}),
        ]
    )
    client = OpenMeteoClient(httpx.Client(), ["https://api.open-meteo.com/v1/forecast", "https://relay.example/api/forecast"])
    start, hours = window_for(DEP, 24)
    out = client.fetch([(39.0, -105.0)], start, hours)
    assert out[(39.0, -105.0)].wind[0] == 12
    assert direct.call_count == 1  # no waiting on a throttled source while another has quota
    assert relay.call_count == 2 and len(waits) == 1  # the last source left backs off and retries
    client.fetch([(41.0, -105.0)], start, hours)
    assert direct.call_count == 1  # skipped for the rest of the minute


def test_relay_timeout_502_is_retried_not_fatal(mock_apis, monkeypatch):
    monkeypatch.setattr("planner.providers.weather._backoff", lambda *a: None)
    mock_apis.get("https://api.open-meteo.com/v1/forecast").mock(return_value=httpx.Response(502))
    relay = mock_apis.get("https://relay.example/api/forecast").mock(
        side_effect=[
            httpx.Response(502, json={"error": True, "reason": "upstream unavailable: TimeoutError"}),
            make_weather_handler(lambda la, lo: {"wind": 9}),
        ]
    )
    client = OpenMeteoClient(httpx.Client(), ["https://api.open-meteo.com/v1/forecast", "https://relay.example/api/forecast"])
    start, hours = window_for(DEP, 24)
    assert client.fetch([(39.0, -105.0)], start, hours)[(39.0, -105.0)].wind[0] == 9
    assert relay.call_count == 2
