"""Open-Meteo hourly forecasts, batched and cached per location.

One HTTP request carries up to ``CHUNK`` locations, chunks run in parallel,
and every location's series is cached individually so overlapping routes and
repeat trips never refetch the same grid cell.
"""

from __future__ import annotations

import logging
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta

import httpx
from django.core.cache import cache

from ..domain.risk import Conditions
from .errors import ProviderError

log = logging.getLogger(__name__)

HOURLY_VARS = ("wind_speed_10m", "wind_gusts_10m", "rain", "showers", "snowfall", "temperature_2m", "weather_code")
CHUNK = 100
PARALLEL = 3
CACHE_TTL_S = 30 * 60
SNAP_DEG = 0.05  # ~5 km; well inside the forecast models' native resolution

LatLon = tuple[float, float]


def snap(p: LatLon, step: float = SNAP_DEG) -> LatLon:
    return (round(round(p[0] / step) * step, 4), round(round(p[1] / step) * step, 4))


@dataclass(frozen=True)
class HourlySeries:
    start: datetime  # UTC, on the hour
    wind: tuple[float, ...]
    gust: tuple[float, ...]
    rain: tuple[float, ...]  # rain + showers, in/hr
    snow: tuple[float, ...]  # in/hr
    temp: tuple[float, ...]
    code: tuple[int, ...]

    @property
    def hours(self) -> int:
        return len(self.wind)

    def at(self, t: datetime) -> Conditions | None:
        """Conditions at ``t``, linearly interpolated between forecast hours."""
        x = (t - self.start).total_seconds() / 3600
        if x < 0 or x > self.hours - 1:
            return None
        i = min(int(x), self.hours - 2) if self.hours > 1 else 0
        f = x - i if self.hours > 1 else 0.0

        def lerp(arr: tuple[float, ...]) -> float:
            if self.hours == 1:
                return arr[0]
            return arr[i] + f * (arr[i + 1] - arr[i])

        nearest = i + (1 if f >= 0.5 and self.hours > 1 else 0)
        return Conditions(
            wind_mph=round(lerp(self.wind), 1),
            gust_mph=round(lerp(self.gust), 1),
            rain_in_hr=round(lerp(self.rain), 3),
            snow_in_hr=round(lerp(self.snow), 3),
            temp_f=round(lerp(self.temp), 1),
            weather_code=self.code[nearest],
        )

    def hour(self, h: int) -> Conditions | None:
        if not 0 <= h < self.hours:
            return None
        return Conditions(
            wind_mph=self.wind[h],
            gust_mph=self.gust[h],
            rain_in_hr=self.rain[h],
            snow_in_hr=self.snow[h],
            temp_f=self.temp[h],
            weather_code=self.code[h],
        )


def _clean(values: list | None, n: int) -> tuple[float, ...]:
    values = values or []
    out = [float(v) if v is not None else 0.0 for v in values[:n]]
    out += [0.0] * (n - len(out))
    return tuple(out)


def parse_location(payload: dict, start: datetime, hours: int) -> HourlySeries:
    h = payload.get("hourly") or {}
    rain = _clean(h.get("rain"), hours)
    showers = _clean(h.get("showers"), hours)
    return HourlySeries(
        start=start,
        wind=_clean(h.get("wind_speed_10m"), hours),
        gust=_clean(h.get("wind_gusts_10m"), hours),
        rain=tuple(round(a + b, 3) for a, b in zip(rain, showers)),
        snow=_clean(h.get("snowfall"), hours),
        temp=_clean(h.get("temperature_2m"), hours),
        code=tuple(int(v) for v in _clean(h.get("weather_code"), hours)),
    )


def window_for(departure: datetime, hours_needed: float) -> tuple[datetime, int]:
    """Day-aligned fetch window: aligning to midnight UTC lets different trips
    in the same area share cache entries."""
    dep = departure.astimezone(UTC)
    start = dep.replace(hour=0, minute=0, second=0, microsecond=0)
    end = dep + timedelta(hours=hours_needed + 1)
    days = max(1, -(-int((end - start).total_seconds()) // 86400))
    return start, days * 24


class OpenMeteoClient:
    def __init__(self, http: httpx.Client, base_url: str = "https://api.open-meteo.com/v1/forecast", api_key: str = ""):
        self.http = http
        self.base_url = base_url
        self.api_key = api_key

    @staticmethod
    def _key(p: LatLon, start: datetime, hours: int) -> str:
        return f"wx:v1:{p[0]:.4f}:{p[1]:.4f}:{start:%Y%m%d%H}:{hours}"

    def fetch(self, points: list[LatLon], start: datetime, hours: int) -> dict[LatLon, HourlySeries]:
        unique = list(dict.fromkeys(points))
        result: dict[LatLon, HourlySeries] = {}
        keys = {p: self._key(p, start, hours) for p in unique}
        cached = cache.get_many(list(keys.values()))
        missing = []
        for p in unique:
            hit = cached.get(keys[p])
            if hit is not None:
                result[p] = hit
            else:
                missing.append(p)
        if missing:
            chunks = [missing[i : i + CHUNK] for i in range(0, len(missing), CHUNK)]
            with ThreadPoolExecutor(max_workers=PARALLEL) as pool:
                for chunk, series in zip(chunks, pool.map(lambda c: self._fetch_chunk(c, start, hours), chunks)):
                    result.update(dict(zip(chunk, series)))
            cache.set_many({keys[p]: result[p] for p in missing}, CACHE_TTL_S)
        log.info("weather: %d points (%d cached, %d fetched)", len(unique), len(unique) - len(missing), len(missing))
        return result

    def _fetch_chunk(self, chunk: list[LatLon], start: datetime, hours: int) -> list[HourlySeries]:
        end = start + timedelta(hours=hours - 1)
        params = {
            "latitude": ",".join(f"{p[0]:.4f}" for p in chunk),
            "longitude": ",".join(f"{p[1]:.4f}" for p in chunk),
            "hourly": ",".join(HOURLY_VARS),
            "wind_speed_unit": "mph",
            "precipitation_unit": "inch",
            "temperature_unit": "fahrenheit",
            "timezone": "GMT",
            "start_hour": start.strftime("%Y-%m-%dT%H:00"),
            "end_hour": end.strftime("%Y-%m-%dT%H:00"),
        }
        if self.api_key:
            params["apikey"] = self.api_key
        data = self._get(params)
        payloads = data if isinstance(data, list) else [data]
        if len(payloads) != len(chunk):
            raise ProviderError("weather", f"expected {len(chunk)} locations, got {len(payloads)}")
        return [parse_location(p, start, hours) for p in payloads]

    def _get(self, params: dict) -> dict | list:
        last_exc: Exception | None = None
        for attempt in range(3):
            try:
                resp = self.http.get(self.base_url, params=params, timeout=20)
                if resp.status_code == 429 or resp.status_code >= 500:
                    last_exc = ProviderError("weather", f"Open-Meteo HTTP {resp.status_code}")
                    _backoff(attempt)
                    continue
                if resp.status_code != 200:
                    reason = _reason(resp)
                    raise ProviderError("weather", f"Open-Meteo rejected the request: {reason}")
                return resp.json()
            except httpx.HTTPError as exc:
                last_exc = exc
                _backoff(attempt)
        raise ProviderError("weather", f"Open-Meteo unavailable ({last_exc})")


def _reason(resp: httpx.Response) -> str:
    try:
        return resp.json().get("reason", resp.text[:200])
    except ValueError:
        return resp.text[:200]


def _backoff(attempt: int) -> None:
    import time

    time.sleep(0.4 * (2**attempt))
