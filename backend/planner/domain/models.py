"""Core domain objects shared by providers and the planning pipeline."""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime

from .geo import LatLon, cumulative_distances, interpolate_series, point_at_distance


@dataclass(frozen=True)
class Place:
    lat: float
    lon: float
    label: str = ""

    @property
    def latlon(self) -> LatLon:
        return (self.lat, self.lon)


@dataclass
class Route:
    """A drivable route with a distance → driving-time profile.

    ``cum_drive_s`` is *driving* time only (no rest stops); HOS stops are
    layered on top by :mod:`planner.domain.hos`.
    """

    id: str
    provider: str
    coords: list[LatLon]
    cum_dist_m: list[float]
    cum_drive_s: list[float]
    roads: list[str] = field(default_factory=list)
    label: str = ""
    traffic_delay_s: float = 0.0
    is_generated_alternative: bool = False

    @property
    def distance_m(self) -> float:
        return self.cum_dist_m[-1]

    @property
    def drive_s(self) -> float:
        return self.cum_drive_s[-1]

    def drive_time_at(self, distance_m: float) -> float:
        return interpolate_series(self.cum_dist_m, self.cum_drive_s, distance_m)

    def point_at(self, distance_m: float) -> LatLon:
        return point_at_distance(self.coords, self.cum_dist_m, distance_m)

    @property
    def name(self) -> str:
        if self.roads:
            return "via " + " · ".join(self.roads[:3])
        return self.label or f"Route {self.id}"


def build_route(
    *,
    route_id: str,
    provider: str,
    coords: list[LatLon],
    time_anchors: list[tuple[float, float]] | None = None,
    segment_durations: list[float] | None = None,
    max_speed_mps: float | None = None,
    roads: list[str] | None = None,
    traffic_delay_s: float = 0.0,
    generated: bool = False,
) -> Route:
    """Build a :class:`Route` from raw provider data.

    Driving time comes either from per-segment durations (OSRM annotations)
    or from sparse ``(distance_m, time_s)`` anchors (TomTom guidance), which
    are interpolated linearly by distance. ``max_speed_mps`` caps the implied
    speed of every segment (used to turn car estimates into truck estimates).
    """
    cum = cumulative_distances(coords)
    if segment_durations is not None:
        if len(segment_durations) != len(coords) - 1:
            raise ValueError("segment_durations must have len(coords) - 1 entries")
        times = [0.0]
        for i, dur in enumerate(segment_durations):
            seg_m = cum[i + 1] - cum[i]
            if max_speed_mps:
                dur = max(dur, seg_m / max_speed_mps)
            times.append(times[-1] + dur)
    elif time_anchors:
        xs = [0.0] + [a[0] for a in time_anchors]
        ys = [0.0] + [a[1] for a in time_anchors]
        # anchors must be monotonic; drop any regressions defensively
        mx, my = [xs[0]], [ys[0]]
        for x, y in zip(xs[1:], ys[1:]):
            if x >= mx[-1] and y >= my[-1]:
                mx.append(x)
                my.append(y)
        times = [interpolate_series(mx, my, d) for d in cum]
        if max_speed_mps:
            capped = [0.0]
            for i in range(1, len(cum)):
                seg_m = cum[i] - cum[i - 1]
                capped.append(capped[-1] + max(times[i] - times[i - 1], seg_m / max_speed_mps))
            times = capped
    else:
        raise ValueError("need segment_durations or time_anchors")

    return Route(
        id=route_id,
        provider=provider,
        coords=coords,
        cum_dist_m=cum,
        cum_drive_s=times,
        roads=list(roads or []),
        traffic_delay_s=traffic_delay_s,
        is_generated_alternative=generated,
    )


@dataclass(frozen=True)
class Checkpoint:
    mile: float
    lat: float
    lon: float
    drive_s: float
    eta: datetime
