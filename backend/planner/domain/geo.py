"""Small, dependency-free geodesy helpers.

Coordinates are always ``(lat, lon)`` tuples in degrees inside the domain layer.
External formats (GeoJSON's ``[lon, lat]``) are converted at the edges.
"""

from __future__ import annotations

import math
from bisect import bisect_right
from collections.abc import Sequence

EARTH_RADIUS_M = 6_371_008.8
METERS_PER_MILE = 1609.344
WEB_MERCATOR_R = 6_378_137.0

LatLon = tuple[float, float]


def haversine_m(a: LatLon, b: LatLon) -> float:
    """Great-circle distance between two points, in meters."""
    lat1, lon1 = map(math.radians, a)
    lat2, lon2 = map(math.radians, b)
    dlat, dlon = lat2 - lat1, lon2 - lon1
    h = math.sin(dlat / 2) ** 2 + math.cos(lat1) * math.cos(lat2) * math.sin(dlon / 2) ** 2
    return 2 * EARTH_RADIUS_M * math.asin(min(1.0, math.sqrt(h)))


def cumulative_distances(coords: Sequence[LatLon]) -> list[float]:
    """Running distance (m) at every vertex of a polyline, starting at 0."""
    out = [0.0]
    for prev, cur in zip(coords, coords[1:]):
        out.append(out[-1] + haversine_m(prev, cur))
    return out


def interpolate_series(xs: Sequence[float], ys: Sequence[float], x: float) -> float:
    """Piecewise-linear interpolation of ``ys`` over monotonic ``xs`` (clamped)."""
    if x <= xs[0]:
        return ys[0]
    if x >= xs[-1]:
        return ys[-1]
    i = bisect_right(xs, x) - 1
    x0, x1 = xs[i], xs[i + 1]
    if x1 == x0:
        return ys[i + 1]
    t = (x - x0) / (x1 - x0)
    return ys[i] + t * (ys[i + 1] - ys[i])


def point_at_distance(coords: Sequence[LatLon], cum: Sequence[float], d: float) -> LatLon:
    """Point located ``d`` meters along the polyline (clamped to its ends)."""
    if d <= 0:
        return coords[0]
    if d >= cum[-1]:
        return coords[-1]
    i = bisect_right(cum, d) - 1
    seg = cum[i + 1] - cum[i]
    t = 0.0 if seg == 0 else (d - cum[i]) / seg
    (la0, lo0), (la1, lo1) = coords[i], coords[i + 1]
    return (la0 + t * (la1 - la0), lo0 + t * (lo1 - lo0))


def bearing_deg(a: LatLon, b: LatLon) -> float:
    lat1, lon1 = map(math.radians, a)
    lat2, lon2 = map(math.radians, b)
    dlon = lon2 - lon1
    x = math.sin(dlon) * math.cos(lat2)
    y = math.cos(lat1) * math.sin(lat2) - math.sin(lat1) * math.cos(lat2) * math.cos(dlon)
    return (math.degrees(math.atan2(x, y)) + 360) % 360


def destination_point(origin: LatLon, bearing: float, distance_m: float) -> LatLon:
    lat1, lon1 = map(math.radians, origin)
    brg = math.radians(bearing)
    dr = distance_m / EARTH_RADIUS_M
    lat2 = math.asin(math.sin(lat1) * math.cos(dr) + math.cos(lat1) * math.sin(dr) * math.cos(brg))
    lon2 = lon1 + math.atan2(
        math.sin(brg) * math.sin(dr) * math.cos(lat1),
        math.cos(dr) - math.sin(lat1) * math.sin(lat2),
    )
    return (math.degrees(lat2), (math.degrees(lon2) + 540) % 360 - 180)


def simplify_indices(coords: Sequence[LatLon], tolerance_deg: float) -> list[int]:
    """Ramer–Douglas–Peucker; returns the indices of the vertices to keep.

    Returning indices (rather than points) lets callers keep parallel arrays
    such as cumulative time aligned with the simplified geometry.
    """
    n = len(coords)
    if n <= 2:
        return list(range(n))
    keep = [False] * n
    keep[0] = keep[-1] = True
    stack = [(0, n - 1)]
    tol2 = tolerance_deg * tolerance_deg
    while stack:
        start, end = stack.pop()
        (ay, ax), (by, bx) = coords[start], coords[end]
        dx, dy = bx - ax, by - ay
        seg2 = dx * dx + dy * dy
        best, best_i = -1.0, -1
        for i in range(start + 1, end):
            py, px = coords[i]
            if seg2 == 0:
                d2 = (px - ax) ** 2 + (py - ay) ** 2
            else:
                t = max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / seg2))
                d2 = (px - ax - t * dx) ** 2 + (py - ay - t * dy) ** 2
            if d2 > best:
                best, best_i = d2, i
        if best > tol2 and best_i != -1:
            keep[best_i] = True
            stack.append((start, best_i))
            stack.append((best_i, end))
    return [i for i, k in enumerate(keep) if k]


def to_mercator(p: LatLon) -> tuple[float, float]:
    lat, lon = p
    lat = max(-85.05112878, min(85.05112878, lat))
    x = WEB_MERCATOR_R * math.radians(lon)
    y = WEB_MERCATOR_R * math.log(math.tan(math.pi / 4 + math.radians(lat) / 2))
    return x, y


def from_mercator(x: float, y: float) -> LatLon:
    lon = math.degrees(x / WEB_MERCATOR_R)
    lat = math.degrees(2 * math.atan(math.exp(y / WEB_MERCATOR_R)) - math.pi / 2)
    return (lat, lon)


def distance_to_polyline_m(p: LatLon, line: Sequence[LatLon]) -> float:
    """Approximate distance from ``p`` to a polyline using a local
    equirectangular projection (accurate to <1% for the ~100 km scales used)."""
    lat0 = math.radians(p[0])
    kx = math.cos(lat0) * EARTH_RADIUS_M * math.pi / 180
    ky = EARTH_RADIUS_M * math.pi / 180
    px, py = p[1] * kx, p[0] * ky
    best = math.inf
    for (alat, alon), (blat, blon) in zip(line, line[1:]):
        ax, ay, bx, by = alon * kx, alat * ky, blon * kx, blat * ky
        dx, dy = bx - ax, by - ay
        seg2 = dx * dx + dy * dy
        t = 0.0 if seg2 == 0 else max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / seg2))
        d2 = (px - ax - t * dx) ** 2 + (py - ay - t * dy) ** 2
        if d2 < best:
            best = d2
    return math.sqrt(best)


def loop_free_indices(coords: Sequence[LatLon], precision: int = 5) -> list[int]:
    """Indices of the vertices left after cutting every loop (a vertex visited
    twice), e.g. the out-and-back spur a via point can introduce.

    For a revisited vertex the *latest* index is kept, so consecutive kept
    indices always differ by exactly one: segment ``k`` of the result is
    segment ``out[k]`` of the input, which keeps per-segment data aligned.
    """
    seen: dict[tuple[float, float], int] = {}
    out: list[int] = []
    for i, c in enumerate(coords):
        key = (round(c[0], precision), round(c[1], precision))
        if key in seen:
            pos = seen[key]
            for dropped in out[pos + 1 :]:
                d = coords[dropped]
                seen.pop((round(d[0], precision), round(d[1], precision)), None)
            del out[pos + 1 :]
            out[pos] = i
            continue
        seen[key] = len(out)
        out.append(i)
    return out
