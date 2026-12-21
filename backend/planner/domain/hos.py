"""FMCSA Hours-of-Service aware trip timing.

A property-carrying driver may drive at most 11 hours before a 10-hour
off-duty rest, and must take a 30-minute break after 8 cumulative hours of
driving. Ignoring these stops makes every checkpoint ETA on a long trip wrong
by hours — and with it, the forecast hour we sample. This module turns
"driving seconds" into "wall-clock seconds" by inserting those stops.

Simplifications (documented in the README): the driver starts the trip fresh,
the 14-hour on-duty window and the 60/70-hour cycle are not modelled, and
stops happen exactly when a limit is reached.
"""

from __future__ import annotations

from dataclasses import dataclass

HOUR = 3600.0


@dataclass(frozen=True)
class HosRules:
    drive_before_break_s: float = 8 * HOUR
    break_s: float = 0.5 * HOUR
    drive_per_shift_s: float = 11 * HOUR
    rest_s: float = 10 * HOUR


@dataclass(frozen=True)
class Stop:
    kind: str  # "break" | "rest"
    drive_s: float  # driving time completed when the stop begins
    wall_start_s: float  # seconds after departure the stop begins
    duration_s: float

    @property
    def wall_end_s(self) -> float:
        return self.wall_start_s + self.duration_s


def plan_stops(total_drive_s: float, rules: HosRules | None = None) -> list[Stop]:
    rules = rules or HosRules()
    stops: list[Stop] = []
    drive = wall = since_break = shift = 0.0
    eps = 1e-6
    while True:
        to_break = rules.drive_before_break_s - since_break
        to_rest = rules.drive_per_shift_s - shift
        step = min(to_break, to_rest)
        if drive + step >= total_drive_s - eps:
            return stops  # arrive before the next mandatory stop
        drive += step
        wall += step
        since_break += step
        shift += step
        if to_rest <= to_break:
            stops.append(Stop("rest", drive, wall, rules.rest_s))
            wall += rules.rest_s
            shift = since_break = 0.0
        else:
            stops.append(Stop("break", drive, wall, rules.break_s))
            wall += rules.break_s
            since_break = 0.0


def wall_time(drive_s: float, stops: list[Stop]) -> float:
    """Elapsed wall-clock seconds when ``drive_s`` of driving is complete.

    A point reached exactly when a stop begins is reached *before* the stop.
    """
    return drive_s + sum(s.duration_s for s in stops if s.drive_s < drive_s)


def drive_time_at_wall(wall_s: float, stops: list[Stop]) -> float:
    """Inverse of :func:`wall_time`: driving seconds completed at ``wall_s``
    (constant while the truck is parked)."""
    parked = 0.0
    for s in stops:
        if wall_s <= s.wall_start_s:
            break
        if wall_s < s.wall_end_s:
            return s.drive_s
        parked += s.duration_s
    return wall_s - parked
