"""Routing providers.

* :class:`TomTomRouting` — true truck routing (commercial vehicle, gross
  weight from the load, live traffic, departure-time aware). Used when
  ``TOMTOM_API_KEY`` is set.
* :class:`OsrmRouting` — keyless fallback (public OSRM). Car durations are
  converted to truck estimates by capping every segment at 65 mph.

Providers often return fewer than three genuinely different routes (OSRM's
public server returns at most two on long trips). :func:`diversify` then
asks the same provider for routes forced through perpendicular "via" points
around the midpoint and keeps only candidates that are materially different
(< 80 % shared road) and reasonable (≤ 1.6× the fastest duration).
"""

from __future__ import annotations

import contextlib
import logging
import re
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta

import httpx
from django.conf import settings
from django.core.cache import cache

from ..domain.geo import (
    LatLon,
    bearing_deg,
    cumulative_distances,
    destination_point,
    haversine_m,
    loop_free_indices,
)
from ..domain.models import Place, Route, build_route
from .errors import NoRouteError, ProviderError

log = logging.getLogger(__name__)

TRUCK_MAX_MPS = 65 * 1609.344 / 3600  # 65 mph
LB_TO_KG = 0.45359237
TRACTOR_TRAILER_TARE_LB = 35_000  # empty tractor + 53' trailer, typical
ROUTE_CACHE_TTL_S = 60 * 60
MAX_ROUTES = 3
SIMILARITY_LIMIT = 0.8
MIN_VIA_OFFSET_M = 4_000
MAX_DURATION_RATIO = 1.6


class RoutingProvider:
    name = "base"

    def routes(self, origin: Place, dest: Place, load_lb: float, departure: datetime) -> list[Route]:
        raise NotImplementedError

    def route_via(self, origin: Place, via: LatLon, dest: Place, load_lb: float, departure: datetime) -> Route | None:
        raise NotImplementedError


# --------------------------------------------------------------------------- helpers


def _norm_road(name: str) -> str:
    name = name.strip()
    name = re.sub(r"^(I|US|SR|CA|TX|CO)\s+(\d+[A-Z]?)$", r"\1-\2", name)
    return name


def _cells(route: Route, step_m: float = 1000.0, cell_deg: float = 0.02) -> set[tuple[int, int]]:
    out = set()
    d = 0.0
    while d <= route.distance_m:
        lat, lon = route.point_at(d)
        out.add((int(lat // cell_deg), int(lon // cell_deg)))
        d += step_m
    return out


def similarity(a: Route, b: Route) -> float:
    """Share of the shorter route's road that the other route also uses.
    Grid cells scale with trip length so short city trips aren't all "same"."""
    length = min(a.distance_m, b.distance_m)
    cell = 0.02 if length > 150_000 else 0.006
    step = 1000.0 if length > 150_000 else 250.0
    ca, cb = _cells(a, step, cell), _cells(b, step, cell)
    if not ca or not cb:
        return 1.0
    return len(ca & cb) / min(len(ca), len(cb))


def via_candidates(base: Route, origin: Place, dest: Place) -> list[LatLon]:
    straight = haversine_m(origin.latlon, dest.latlon)
    out = []
    for pos, offsets in ((0.5, (0.12, -0.12, 0.22, -0.22)), (0.35, (0.15, -0.15)), (0.65, (0.15, -0.15))):
        d = base.distance_m * pos
        p = base.point_at(d)
        a = base.point_at(max(0.0, d - 0.05 * base.distance_m))
        b = base.point_at(min(base.distance_m, d + 0.05 * base.distance_m))
        heading = bearing_deg(a, b)
        for f in offsets:
            offset = max(abs(f) * straight, MIN_VIA_OFFSET_M)
            out.append(destination_point(p, (heading + (90 if f > 0 else -90)) % 360, offset))
    return out


def diversify(
    provider: RoutingProvider, routes: list[Route], origin: Place, dest: Place, load_lb: float, departure: datetime
) -> list[Route]:
    chosen: list[Route] = []
    for r in sorted(routes, key=lambda r: r.drive_s):
        if all(similarity(r, c) < SIMILARITY_LIMIT for c in chosen):
            chosen.append(r)
    if len(chosen) >= MAX_ROUTES or not chosen:
        return chosen[:MAX_ROUTES]

    fastest = chosen[0]
    vias = via_candidates(fastest, origin, dest)
    with ThreadPoolExecutor(max_workers=3) as pool:
        results = list(pool.map(lambda v: _safe_via(provider, origin, v, dest, load_lb, departure), vias))
    candidates = sorted((r for r in results if r is not None), key=lambda r: r.drive_s)
    for cand in candidates:
        if len(chosen) >= MAX_ROUTES:
            break
        if cand.drive_s > fastest.drive_s * MAX_DURATION_RATIO:
            continue
        if all(similarity(cand, c) < SIMILARITY_LIMIT for c in chosen):
            cand.is_generated_alternative = True
            chosen.append(cand)
    return chosen


def _safe_via(provider, origin, via, dest, load_lb, departure) -> Route | None:
    try:
        return provider.route_via(origin, via, dest, load_lb, departure)
    except ProviderError as exc:
        log.info("via candidate failed: %s", exc)
        return None


def finalize(routes: list[Route]) -> list[Route]:
    """Order by driving time and assign stable letter ids A, B, C."""
    routes = sorted(routes, key=lambda r: r.drive_s)[:MAX_ROUTES]
    for i, r in enumerate(routes):
        r.id = "ABC"[i]
    return routes


# --------------------------------------------------------------------------- OSRM


def _drop_spurs(coords: list[LatLon], durations: list[float]) -> tuple[list[LatLon], list[float]]:
    """Remove loops (a vertex revisited) together with their segment durations."""
    keep = loop_free_indices(coords)
    if len(keep) == len(coords):
        return coords, durations
    return [coords[i] for i in keep], [durations[i] for i in keep[:-1]]


class OsrmRouting(RoutingProvider):
    name = "osrm"

    def __init__(self, http: httpx.Client, base_url: str = "https://router.project-osrm.org"):
        self.http = http
        self.base_url = base_url.rstrip("/")

    def _request(self, points: list[LatLon], alternatives: int) -> list[Route]:
        coord_str = ";".join(f"{lon:.6f},{lat:.6f}" for lat, lon in points)
        url = f"{self.base_url}/route/v1/driving/{coord_str}"
        params = {
            "alternatives": str(alternatives) if alternatives else "false",
            "overview": "full",
            "geometries": "geojson",
            "annotations": "duration",
            "steps": "true",
        }
        try:
            resp = self.http.get(url, params=params, timeout=30, headers={"User-Agent": "weather-aware-truck-routing/1.0"})
        except httpx.HTTPError as exc:
            raise ProviderError("routing", f"OSRM unavailable ({exc})") from exc
        if resp.status_code == 429:
            raise ProviderError("routing", "OSRM rate limit reached, try again in a minute")
        try:
            data = resp.json()
        except ValueError as exc:
            raise ProviderError("routing", f"OSRM HTTP {resp.status_code}") from exc
        code = data.get("code")
        if code in ("NoRoute", "NoSegment"):
            raise NoRouteError("routing", "No drivable route connects these places")
        if code != "Ok":
            raise ProviderError("routing", f"OSRM error: {data.get('message') or code}")
        return [self._parse(r, generated=len(points) > 2) for r in data.get("routes", [])]

    @staticmethod
    def _parse(r: dict, generated: bool) -> Route:
        coords = [(c[1], c[0]) for c in r["geometry"]["coordinates"]]
        durations: list[float] = []
        for leg in r["legs"]:
            durations.extend(leg["annotation"]["duration"])
        roads: list[str] = []
        for leg in r["legs"]:
            for name in (leg.get("summary") or "").split(","):
                name = _norm_road(name)
                if name and name not in roads:
                    roads.append(name)
        if generated:
            # A via point off the highway can produce an out-and-back spur.
            # Cut it, keeping each surviving segment's own duration.
            coords, durations = _drop_spurs(coords, durations)
        return build_route(
            route_id="?",
            provider="osrm",
            coords=coords,
            segment_durations=durations,
            max_speed_mps=TRUCK_MAX_MPS,
            roads=roads,
            generated=generated,
        )

    def routes(self, origin, dest, load_lb, departure):
        return self._request([origin.latlon, dest.latlon], alternatives=3)

    def route_via(self, origin, via, dest, load_lb, departure):
        routes = self._request([origin.latlon, via, dest.latlon], alternatives=0)
        return routes[0] if routes else None


# --------------------------------------------------------------------------- TomTom


class TomTomRouting(RoutingProvider):
    name = "tomtom"

    def __init__(self, http: httpx.Client, api_key: str, base_url: str = "https://api.tomtom.com"):
        self.http = http
        self.api_key = api_key
        self.base_url = base_url.rstrip("/")

    def _params(self, load_lb: float, departure: datetime, alternatives: int) -> dict:
        gross_kg = int((load_lb + TRACTOR_TRAILER_TARE_LB) * LB_TO_KG)
        now = datetime.now(UTC)
        params = {
            "key": self.api_key,
            "travelMode": "truck",
            "vehicleCommercial": "true",
            "vehicleWeight": str(gross_kg),
            "vehicleMaxSpeed": "105",  # km/h ≈ 65 mph, a typical governed truck
            # typical tractor + 53 ft trailer, so height/length restrictions apply
            "vehicleHeight": "4.1",
            "vehicleLength": "21.9",
            "vehicleWidth": "2.6",
            "routeType": "fastest",
            "traffic": "true",
            "routeRepresentation": "polyline",
            "instructionsType": "coded",
            "maxAlternatives": str(alternatives),
        }
        if departure > now + timedelta(minutes=1):
            params["departAt"] = departure.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")
        return params

    def _request(self, points: list[LatLon], load_lb: float, departure: datetime, alternatives: int) -> list[Route]:
        loc = ":".join(f"{lat:.6f},{lon:.6f}" for lat, lon in points)
        url = f"{self.base_url}/routing/1/calculateRoute/{loc}/json"
        try:
            resp = self.http.get(url, params=self._params(load_lb, departure, alternatives), timeout=30)
        except httpx.HTTPError as exc:
            raise ProviderError("routing", f"TomTom unavailable ({exc})") from exc
        if resp.status_code == 400:
            detail = ""
            with contextlib.suppress(ValueError):
                detail = resp.json().get("detailedError", {}).get("message", "")
            if "no route" in detail.lower() or "cannot find" in detail.lower():
                raise NoRouteError("routing", "No truck-legal route connects these places")
            raise ProviderError("routing", f"TomTom rejected the request: {detail or resp.text[:160]}")
        if resp.status_code in (401, 403):
            raise ProviderError("routing", "TomTom API key was rejected")
        if resp.status_code != 200:
            raise ProviderError("routing", f"TomTom HTTP {resp.status_code}")
        data = resp.json()
        return [self._parse(r, generated=len(points) > 2) for r in data.get("routes", [])]

    @staticmethod
    def _parse(r: dict, generated: bool) -> Route:
        coords: list[LatLon] = []
        for leg in r["legs"]:
            pts = [(p["latitude"], p["longitude"]) for p in leg["points"]]
            if coords and pts and coords[-1] == pts[0]:
                pts = pts[1:]
            coords.extend(pts)
        summary = r["summary"]
        instructions = (r.get("guidance") or {}).get("instructions") or []
        anchors = [
            (float(i["routeOffsetInMeters"]), float(i["travelTimeInSeconds"]))
            for i in instructions
            if "routeOffsetInMeters" in i and "travelTimeInSeconds" in i
        ]
        anchors.append((float(summary["lengthInMeters"]), float(summary["travelTimeInSeconds"])))
        anchors.sort()

        # Road names weighted by the distance driven on each.
        road_m: Counter[str] = Counter()
        first_seen: dict[str, float] = {}
        for cur, nxt in zip(instructions, instructions[1:] + [None]):
            numbers = cur.get("roadNumbers") or []
            if not numbers:
                continue
            start = cur.get("routeOffsetInMeters", 0)
            end = nxt.get("routeOffsetInMeters", summary["lengthInMeters"]) if nxt else summary["lengthInMeters"]
            name = _norm_road(numbers[0])
            road_m[name] += max(0, end - start)
            first_seen.setdefault(name, start)
        top = [name for name, _ in road_m.most_common(3)]
        top.sort(key=lambda n: first_seen[n])

        route = build_route(
            route_id="?",
            provider="tomtom",
            coords=coords,
            time_anchors=_rescale(anchors, coords),
            roads=top,
            traffic_delay_s=float(summary.get("trafficDelayInSeconds", 0)),
            generated=generated,
        )
        if generated:
            # a via point can snap onto a dead end: cut the out-and-back spur
            durations = [b - a for a, b in zip(route.cum_drive_s, route.cum_drive_s[1:])]
            kept, kept_d = _drop_spurs(route.coords, durations)
            if len(kept) != len(route.coords):
                route = build_route(
                    route_id="?",
                    provider="tomtom",
                    coords=kept,
                    segment_durations=kept_d,
                    roads=top,
                    traffic_delay_s=route.traffic_delay_s,
                    generated=True,
                )
        return route

    def routes(self, origin, dest, load_lb, departure):
        return self._request([origin.latlon, dest.latlon], load_lb, departure, alternatives=MAX_ROUTES - 1)

    def route_via(self, origin, via, dest, load_lb, departure):
        routes = self._request([origin.latlon, via, dest.latlon], load_lb, departure, alternatives=0)
        return routes[0] if routes else None


def _rescale(anchors: list[tuple[float, float]], coords: list[LatLon]) -> list[tuple[float, float]]:
    """TomTom offsets are along its own measured length; ours (haversine over
    the returned polyline) differ by a fraction of a percent. Rescale so the
    final anchor lands exactly on our polyline length."""
    ours = cumulative_distances(coords)[-1]
    theirs = anchors[-1][0] if anchors else 0
    if theirs <= 0:
        return anchors
    k = ours / theirs
    return [(d * k, t) for d, t in anchors]


# --------------------------------------------------------------------------- facade


def _cache_key(provider: str, origin: Place, dest: Place, load_lb: float, departure: datetime) -> str:
    hour = departure.astimezone(UTC).strftime("%Y%m%d%H") if provider == "tomtom" else "any"
    load_bucket = int(load_lb // 1000) if provider == "tomtom" else 0
    return f"rt:v2:{provider}:{origin.lat:.4f},{origin.lon:.4f}:{dest.lat:.4f},{dest.lon:.4f}:{load_bucket}:{hour}"


def get_routes(http: httpx.Client, origin: Place, dest: Place, load_lb: float, departure: datetime) -> tuple[list[Route], dict]:
    """Return up to three routes plus metadata about which engine served them."""
    providers: list[RoutingProvider] = []
    if settings.TOMTOM_API_KEY:
        providers.append(TomTomRouting(http, settings.TOMTOM_API_KEY))
    providers.append(OsrmRouting(http, settings.OSRM_BASE_URL))

    errors: list[str] = []
    for provider in providers:
        key = _cache_key(provider.name, origin, dest, load_lb, departure)
        cached = cache.get(key)
        if cached is not None:
            return cached, {"provider": provider.name, "cached": True, "fallback_reason": "; ".join(errors) or None}
        try:
            base = provider.routes(origin, dest, load_lb, departure)
            if not base:
                raise NoRouteError("routing", "No drivable route connects these places")
            routes = finalize(diversify(provider, base, origin, dest, load_lb, departure))
        except NoRouteError:
            raise
        except ProviderError as exc:
            log.warning("%s routing failed: %s", provider.name, exc)
            errors.append(f"{provider.name}: {exc.message}")
            continue
        cache.set(key, routes, ROUTE_CACHE_TTL_S)
        return routes, {"provider": provider.name, "cached": False, "fallback_reason": "; ".join(errors) or None}
    raise ProviderError("routing", "All routing providers failed — " + "; ".join(errors))
