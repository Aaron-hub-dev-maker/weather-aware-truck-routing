"""Place search (autocomplete). TomTom Search when a key is configured,
otherwise Photon (OpenStreetMap). Both are biased to North America."""

from __future__ import annotations

import hashlib
import logging

import httpx
from django.conf import settings
from django.core.cache import cache

from .errors import ProviderError

log = logging.getLogger(__name__)

NA_BBOX = (-168.0, 14.0, -52.0, 72.0)  # lon_min, lat_min, lon_max, lat_max
CACHE_TTL_S = 24 * 60 * 60


def _key(q: str) -> str:
    return "geo:v1:" + hashlib.sha1(q.lower().encode()).hexdigest()


def search(http: httpx.Client, q: str, limit: int = 6) -> list[dict]:
    q = q.strip()
    if len(q) < 2:
        return []
    key = _key(f"{q}|{limit}|{bool(settings.TOMTOM_API_KEY)}")
    hit = cache.get(key)
    if hit is not None:
        return hit
    results: list[dict] = []
    tomtom_answered = False
    if settings.TOMTOM_API_KEY:
        try:
            results = _tomtom(http, q, limit)
            tomtom_answered = True
        except ProviderError as exc:
            log.warning("TomTom search failed, using Photon: %s", exc)
    if not results:
        try:
            results = _photon(http, q, limit)
        except ProviderError:
            # TomTom answered "no such place": a second opinion that can't be
            # reached doesn't turn that into an error
            if not tomtom_answered:
                raise
            log.warning("Photon unreachable; returning TomTom's empty answer for %r", q)
    cache.set(key, results, CACHE_TTL_S)
    return results


def _photon(http: httpx.Client, q: str, limit: int) -> list[dict]:
    params = {"q": q, "limit": str(limit), "bbox": ",".join(map(str, NA_BBOX)), "lang": "en"}
    try:
        resp = http.get(
            "https://photon.komoot.io/api/",
            params=params,
            timeout=10,
            headers={"User-Agent": "weather-aware-truck-routing/1.0"},
        )
        resp.raise_for_status()
        data = resp.json()
    except (httpx.HTTPError, ValueError) as exc:
        log.warning("Photon search failed: %s", exc)
        raise ProviderError("geocoding", "Place search is unavailable right now. Please try again.") from exc
    out, seen = [], set()
    for f in data.get("features", []):
        p = f.get("properties", {})
        lon, lat = f["geometry"]["coordinates"]
        parts = [
            p.get("name"),
            p.get("city") if p.get("city") != p.get("name") else None,
            p.get("state"),
            _country(p.get("countrycode")),
        ]
        label = ", ".join(x for x in parts if x)
        if not label or label in seen:
            continue
        seen.add(label)
        out.append(
            {"label": label, "lat": round(lat, 6), "lon": round(lon, 6), "kind": p.get("osm_value") or p.get("type") or "place"}
        )
    return out


def _tomtom(http: httpx.Client, q: str, limit: int) -> list[dict]:
    try:
        resp = http.get(
            f"https://api.tomtom.com/search/2/search/{httpx.QueryParams({'q': q})['q']}.json",
            params={
                "key": settings.TOMTOM_API_KEY,
                "limit": str(limit),
                "typeahead": "true",
                "countrySet": "US,CA,MX",
                # places and addresses; POIs (events, shops) are mostly noise for freight
                "idxSet": "Geo,PAD,Addr,Str",
            },
            timeout=10,
        )
        resp.raise_for_status()
        data = resp.json()
    except (httpx.HTTPError, ValueError) as exc:
        raise ProviderError("geocoding", f"TomTom search unavailable ({exc})") from exc
    out, seen = [], set()
    for r in data.get("results", []):
        addr = r.get("address", {})
        poi = (r.get("poi") or {}).get("name")
        if r.get("type") == "Geography":
            label = addr.get("freeformAddress") or addr.get("municipality")
        else:
            label = ", ".join(x for x in [poi, addr.get("freeformAddress")] if x)
        if addr.get("countryCode") and addr.get("countryCode") != "US":
            label = f"{label}, {addr.get('country')}"
        pos = r.get("position") or {}
        if not label or label in seen or "lat" not in pos:
            continue
        seen.add(label)
        out.append(
            {
                "label": label,
                "lat": round(pos["lat"], 6),
                "lon": round(pos["lon"], 6),
                "kind": (r.get("entityType") or r.get("type") or "place").lower(),
            }
        )
    return out


def _country(code: str | None) -> str | None:
    if not code:
        return None
    return None if code.upper() == "US" else code.upper()
