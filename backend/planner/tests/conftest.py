"""Shared fixtures: fake upstream APIs so tests are deterministic and offline."""

import json
import math
from urllib.parse import parse_qs, urlparse

import httpx
import pytest
import respx
from django.core.cache import cache

from planner.domain import geo


@pytest.fixture(autouse=True)
def _isolate(settings):
    settings.CACHES = {
        "default": {"BACKEND": "django.core.cache.backends.locmem.LocMemCache", "OPTIONS": {"MAX_ENTRIES": 100000}}
    }
    settings.TOMTOM_API_KEY = ""
    settings.REST_FRAMEWORK = {**settings.REST_FRAMEWORK, "DEFAULT_THROTTLE_RATES": {"plan": "1000/min", "geocode": "1000/min"}}
    cache.clear()
    from planner.providers import weather

    weather._cooldown_until.clear()
    yield
    cache.clear()


def osrm_route(start, end, minutes_per_mile=1.0, bend=0.0, n=120, summary="I 70, US 6"):
    """A synthetic OSRM route from start→end with an optional sideways bow."""
    coords = []
    for i in range(n + 1):
        t = i / n
        lat = start[0] + (end[0] - start[0]) * t + bend * math.sin(math.pi * t)
        lon = start[1] + (end[1] - start[1]) * t
        coords.append([lon, lat])
    latlon = [(c[1], c[0]) for c in coords]
    cum = geo.cumulative_distances(latlon)
    durs = [(cum[i + 1] - cum[i]) / geo.METERS_PER_MILE * minutes_per_mile * 60 for i in range(n)]
    return {
        "geometry": {"type": "LineString", "coordinates": coords},
        "legs": [{"annotation": {"duration": durs}, "summary": summary}],
        "distance": cum[-1],
        "duration": sum(durs),
    }


def weather_payload(lat, lon, hours, wind=10.0, rain=0.0, snow=0.0):
    return {
        "latitude": lat,
        "longitude": lon,
        "hourly": {
            "time": [f"t{h}" for h in range(hours)],
            "wind_speed_10m": [wind] * hours,
            "wind_gusts_10m": [wind * 1.4] * hours,
            "wind_direction_10m": [270.0] * hours,
            "rain": [rain] * hours,
            "showers": [0.0] * hours,
            "snowfall": [snow] * hours,
            "temperature_2m": [30.0] * hours,
            "weather_code": [3] * hours,
        },
    }


def make_weather_handler(field_fn):
    """``field_fn(lat, lon) -> dict(wind=…, rain=…, snow=…)``"""

    def handler(request: httpx.Request):
        qs = parse_qs(urlparse(str(request.url)).query)
        lats = [float(x) for x in qs["latitude"][0].split(",")]
        lons = [float(x) for x in qs["longitude"][0].split(",")]
        start, end = qs["start_hour"][0], qs["end_hour"][0]
        from datetime import datetime

        hours = int((datetime.fromisoformat(end) - datetime.fromisoformat(start)).total_seconds() // 3600) + 1
        body = [weather_payload(la, lo, hours, **field_fn(la, lo)) for la, lo in zip(lats, lons)]
        return httpx.Response(200, content=json.dumps(body if len(body) > 1 else body[0]))

    return handler


@pytest.fixture
def mock_apis():
    with respx.mock(assert_all_called=False) as router:
        yield router
