"""Checkpoint placement along a route, with HOS-aware ETAs."""

from __future__ import annotations

from datetime import datetime, timedelta

from .geo import METERS_PER_MILE
from .hos import Stop, wall_time
from .models import Checkpoint, Route

SUPPORTED_INTERVALS_MI = (10, 25, 50)


def checkpoint_miles(total_mi: float, interval_mi: float) -> list[float]:
    """Mile markers 0, k, 2k, … plus the destination itself.

    The destination is always sampled (a driver cares about the weather at
    the dock), even when the last stretch is shorter than the interval.
    """
    if interval_mi <= 0:
        raise ValueError("interval must be positive")
    miles: list[float] = []
    k = 0
    while k * interval_mi < total_mi - 1e-9:
        miles.append(round(k * interval_mi, 3))
        k += 1
    miles.append(round(total_mi, 3))
    return miles


def union_miles(total_mi: float, intervals: tuple[int, ...] = SUPPORTED_INTERVALS_MI) -> list[float]:
    """Every mile marker needed by any interval, so weather is fetched once
    and switching interval in the UI is instant."""
    out: set[float] = set()
    for iv in intervals:
        out.update(checkpoint_miles(total_mi, iv))
    return sorted(out)


def place_checkpoints(route: Route, miles: list[float], departure: datetime, stops: list[Stop]) -> list[Checkpoint]:
    cps: list[Checkpoint] = []
    for mile in miles:
        d = mile * METERS_PER_MILE
        lat, lon = route.point_at(d)
        drive_s = route.drive_time_at(d)
        eta = departure + timedelta(seconds=wall_time(drive_s, stops))
        cps.append(Checkpoint(mile=mile, lat=lat, lon=lon, drive_s=drive_s, eta=eta))
    return cps
