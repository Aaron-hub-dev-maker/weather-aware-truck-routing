"""Open-Meteo hourly forecasts, batched and cached per location.

One HTTP request carries up to ``CHUNK`` locations, chunks run in parallel,
and every location's series is cached individually so overlapping routes and
repeat trips never refetch the same grid cell.
"""

from __future__ import annotations

import logging
import math
import time
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta

import httpx
from django.core.cache import cache

from ..domain.risk import Conditions
from .errors import ProviderError

log = logging.getLogger(__name__)

HOURLY_VARS = (
    "wind_speed_10m",
    "wind_gusts_10m",
    "wind_direction_10m",
    "rain",
    "showers",
    "snowfall",
    "temperature_2m",
    "weather_code",
)
CHUNK = 50  # smaller requests answer faster, so a relay hop stays well inside its timeout
ATTEMPTS = 3
MAX_RETRY_AFTER_S = 5.0
PARALLEL = 4
CACHE_TTL_S = 30 * 60
SNAP_DEG = 0.05  # ~5 km; well inside the forecast models' native resolution
WINDOW_BUCKET_DAYS = 3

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
    wdir: tuple[float, ...] = ()  # degrees, meteorological (from)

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
            # exact hours use that hour's value alone, so a missing neighbour
            # doesn't turn a known value into "unknown"
            if self.hours == 1 or f == 0:
                return arr[i]
            if f == 1:
                return arr[i + 1]
            return arr[i] + f * (arr[i + 1] - arr[i])

        nearest = i + (1 if f >= 0.5 and self.hours > 1 else 0)
        wind, rain, snow = lerp(self.wind), lerp(self.rain), lerp(self.snow)
        if math.isnan(wind) or math.isnan(rain) or math.isnan(snow):
            return None  # a missing forecast value is "unknown", never "safe"
        gust, temp = lerp(self.gust), lerp(self.temp)
        return Conditions(
            wind_mph=wind,
            gust_mph=None if math.isnan(gust) else gust,
            rain_in_hr=rain,
            snow_in_hr=snow,
            temp_f=None if math.isnan(temp) else temp,
            weather_code=self.code[nearest],
            wind_dir_deg=self._direction(i, f),
        )

    def _direction(self, i: int, f: float) -> float | None:
        """Wind direction interpolated as a vector (so 350° and 10° average to
        0°, not 180°)."""
        if not self.wdir:
            return None
        j = i + 1 if self.hours > 1 and f > 0 else i
        a, b = self.wdir[i], self.wdir[j]
        if math.isnan(a) or math.isnan(b):
            return None if math.isnan(a) and math.isnan(b) else (b if math.isnan(a) else a)
        ra, rb = math.radians(a), math.radians(b)
        x = (1 - f) * math.sin(ra) + f * math.sin(rb)
        y = (1 - f) * math.cos(ra) + f * math.cos(rb)
        if x == 0 and y == 0:
            return a
        return math.degrees(math.atan2(x, y)) % 360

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
    """Floats for the first ``n`` hours; missing/null values become NaN."""
    values = values or []
    out = [float(v) if v is not None else math.nan for v in values[:n]]
    out += [math.nan] * (n - len(out))
    return tuple(out)


def parse_location(payload: dict, start: datetime, hours: int) -> HourlySeries:
    h = payload.get("hourly") or {}
    rain = _clean(h.get("rain"), hours)
    showers = _clean(h.get("showers"), hours)
    return HourlySeries(
        start=start,
        wind=_clean(h.get("wind_speed_10m"), hours),
        gust=_clean(h.get("wind_gusts_10m"), hours),
        # liquid precipitation = rain + convective showers (a missing showers value counts as 0)
        rain=tuple(a + (0.0 if math.isnan(b) else b) for a, b in zip(rain, showers)),
        snow=_clean(h.get("snowfall"), hours),
        temp=_clean(h.get("temperature_2m"), hours),
        code=tuple(-1 if math.isnan(v) else int(v) for v in _clean(h.get("weather_code"), hours)),
        wdir=_clean(h.get("wind_direction_10m"), hours),
    )


def window_for(departure: datetime, hours_needed: float) -> tuple[datetime, int]:
    """Day-aligned fetch window: aligning to midnight UTC lets different trips
    in the same area share cache entries."""
    dep = departure.astimezone(UTC)
    start = dep.replace(hour=0, minute=0, second=0, microsecond=0)
    end = dep + timedelta(hours=hours_needed + 1)
    days = max(1, -(-int((end - start).total_seconds()) // 86400))
    days = min(16, -(-days // WINDOW_BUCKET_DAYS) * WINDOW_BUCKET_DAYS)  # share cache across trips
    return start, days * 24


# Sources that hit a quota are skipped until this time (per process): an hour
# for the daily limit, less for the shorter windows.
_cooldown_until: dict[str, float] = {}
DAILY_COOLDOWN_S = 60 * 60
QUOTA_COOLDOWN_S = {"daily": DAILY_COOLDOWN_S, "hourly": 15 * 60, "minutely": 60}
REQUEST_TIMEOUT_S = 30


class OpenMeteoClient:
    """Open-Meteo client with ordered failover between equivalent sources.

    Free hosts share egress IPs and Open-Meteo's free quota is per IP, so the
    API may be exhausted by unrelated tenants. ``base_urls`` lists the direct
    endpoint first and, optionally, a relay with a different egress (see
    ``frontend/api/forecast.ts``). A source that reports a quota limit (daily,
    hourly or per minute) fails over to the next one at once and is skipped
    until that window has passed; the last source left retries with backoff.
    """

    def __init__(
        self,
        http: httpx.Client,
        base_url: str | list[str] = "https://api.open-meteo.com/v1/forecast",
        api_key: str = "",
    ):
        self.http = http
        self.base_urls = [base_url] if isinstance(base_url, str) else [u for u in base_url if u]
        self.api_key = api_key

    @staticmethod
    def _key(p: LatLon, start: datetime, hours: int) -> str:
        return f"wx:v2:{p[0]:.4f}:{p[1]:.4f}:{start:%Y%m%d%H}:{hours}"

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
        failures: list[ProviderError] = []
        if missing:
            chunks = [missing[i : i + CHUNK] for i in range(0, len(missing), CHUNK)]
            with ThreadPoolExecutor(max_workers=PARALLEL) as pool:
                futures = {pool.submit(self._fetch_chunk, c, start, hours): c for c in chunks}
                for fut, chunk in futures.items():
                    try:
                        got = dict(zip(chunk, fut.result()))
                    except ProviderError as exc:  # keep what succeeded; callers decide if coverage is enough
                        failures.append(exc)
                        continue
                    result.update(got)
                    cache.set_many({keys[p]: s for p, s in got.items()}, CACHE_TTL_S)
        log.info(
            "weather: %d points (%d cached, %d fetched, %d failed)",
            len(unique),
            len(unique) - len(missing),
            len(missing),
            len(unique) - len(result),
        )
        if not result and failures:
            raise failures[0]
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
        now = time.monotonic()
        sources = [u for u in self.base_urls if _cooldown_until.get(u, 0) <= now] or self.base_urls
        last: str = ""
        for base in sources:
            for attempt in range(ATTEMPTS):
                retry_after: float | None = None
                try:
                    resp = self.http.get(base, params=params, timeout=REQUEST_TIMEOUT_S)
                    if resp.status_code == 429:
                        reason = _reason(resp)
                        last = f"rate limited: {reason}"
                        window = next((w for w in QUOTA_COOLDOWN_S if w in reason.lower()), None)
                        if window == "daily" or (window and base != sources[-1]):
                            _cooldown_until[base] = time.monotonic() + QUOTA_COOLDOWN_S[window]
                            log.warning("weather source %s hit its %s quota; failing over", base, window)
                            break  # another source has its own quota: use it now
                        retry_after = _retry_after(resp)
                    elif resp.status_code >= 500:
                        last = f"HTTP {resp.status_code}"
                    elif resp.status_code != 200:
                        raise ProviderError("weather", f"Open-Meteo rejected the request: {_reason(resp)}")
                    else:
                        return resp.json()
                except httpx.HTTPError as exc:
                    last = str(exc) or exc.__class__.__name__
                if attempt < ATTEMPTS - 1:
                    _backoff(attempt, retry_after)
        raise ProviderError("weather", f"Weather service unavailable ({last}). Please try again in a minute.")


def _reason(resp: httpx.Response) -> str:
    try:
        return resp.json().get("reason", resp.text[:200])
    except ValueError:
        return resp.text[:200]


def _retry_after(resp: httpx.Response) -> float | None:
    try:
        return float(resp.headers.get("Retry-After", ""))
    except ValueError:
        return None


def _backoff(attempt: int, retry_after: float | None = None) -> None:
    delay = 0.5 * (2**attempt) if retry_after is None else min(retry_after, MAX_RETRY_AFTER_S)
    time.sleep(delay)
