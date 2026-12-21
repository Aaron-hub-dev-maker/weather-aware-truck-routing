"""Route risk aggregation and the recommendation rule.

Miles attribution: each checkpoint "owns" the stretch of road that is closer
to it than to its neighbours (half-way to the previous and next checkpoint).
This is unbiased — it neither inflates nor hides hazards — and the owned
miles of a route always sum to its length.

Recommendation (assessment rule, applied lexicographically):
  0. fewest No Travel miles (strictly worse than Severe; a route through
     No Travel conditions must never win on a technicality)
  1. fewest Severe miles
  2. fewest High miles
  3. lowest average risk (mile-weighted mean of level 0–4)
  4. shortest travel time
Miles compare at 0.1 mi and average risk at 0.01 so float noise never
decides a recommendation. Miles with no forecast (rare: a partial upstream
failure) are counted as High for ranking, so missing data can never make a
route look safer than it is.
"""

from __future__ import annotations

from dataclasses import dataclass, field

from .risk import RiskLevel

MILE_PRECISION = 1
AVG_PRECISION = 2


def attribute_miles(miles: list[float]) -> list[float]:
    n = len(miles)
    if n == 0:
        return []
    if n == 1:
        return [0.0]
    out = []
    for i, m in enumerate(miles):
        lo = miles[0] if i == 0 else (miles[i - 1] + m) / 2
        hi = miles[-1] if i == n - 1 else (m + miles[i + 1]) / 2
        out.append(hi - lo)
    return out


@dataclass(frozen=True)
class Hazard:
    start_mile: float
    end_mile: float
    level: RiskLevel
    checkpoint_indices: tuple[int, ...]


@dataclass
class RouteRisk:
    miles_by_level: dict[RiskLevel, float]
    avg_risk: float
    max_level: RiskLevel
    hazards: list[Hazard] = field(default_factory=list)
    unknown_miles: float = 0.0

    def miles(self, level: RiskLevel) -> float:
        return self.miles_by_level.get(level, 0.0)


def score_route(miles: list[float], levels: list[RiskLevel | None]) -> RouteRisk:
    weights = attribute_miles(miles)
    by_level = {lvl: 0.0 for lvl in RiskLevel}
    unknown = 0.0
    weighted = known = 0.0
    for w, lvl in zip(weights, levels):
        if lvl is None:
            unknown += w
            continue
        by_level[lvl] += w
        weighted += w * int(lvl)
        known += w
    avg = weighted / known if known > 0 else 0.0
    present = [lvl for lvl in levels if lvl is not None]
    return RouteRisk(
        miles_by_level={k: round(v, 3) for k, v in by_level.items()},
        avg_risk=round(avg, 4),
        max_level=max(present) if present else RiskLevel.LOW,
        hazards=find_hazards(miles, levels),
        unknown_miles=round(unknown, 3),
    )


def find_hazards(miles: list[float], levels: list[RiskLevel | None], threshold: RiskLevel = RiskLevel.HIGH) -> list[Hazard]:
    """Contiguous stretches at or above ``threshold``, with owned-mile bounds."""
    n = len(miles)
    hazards: list[Hazard] = []
    i = 0
    while i < n:
        lvl = levels[i]
        if lvl is None or lvl < threshold:
            i += 1
            continue
        j = i
        worst = lvl
        while j + 1 < n and levels[j + 1] is not None and levels[j + 1] >= threshold:
            j += 1
            worst = max(worst, levels[j])
        start = miles[0] if i == 0 else (miles[i - 1] + miles[i]) / 2
        end = miles[-1] if j == n - 1 else (miles[j] + miles[j + 1]) / 2
        hazards.append(Hazard(round(start, 1), round(end, 1), worst, tuple(range(i, j + 1))))
        i = j + 1
    return hazards


def rank_key(risk: RouteRisk, travel_s: float) -> tuple:
    return (
        round(risk.miles(RiskLevel.NO_TRAVEL), MILE_PRECISION),
        round(risk.miles(RiskLevel.SEVERE), MILE_PRECISION),
        round(risk.miles(RiskLevel.HIGH) + risk.unknown_miles, MILE_PRECISION),
        round(risk.avg_risk, AVG_PRECISION),
        round(travel_s),
    )


CRITERIA = ("no_travel_miles", "severe_miles", "high_miles", "avg_risk", "travel_time")


@dataclass(frozen=True)
class Candidate:
    route_id: str
    risk: RouteRisk
    travel_s: float


@dataclass(frozen=True)
class Comparison:
    """Why ``winner`` beat ``other``: the first criterion that differs."""

    other_id: str
    criterion: str  # one of CRITERIA, or "tie"
    winner_value: float
    other_value: float


@dataclass(frozen=True)
class Recommendation:
    ranking: tuple[str, ...]
    recommended_id: str
    comparisons: tuple[Comparison, ...]
    all_clear: bool  # every route is Low/Moderate everywhere
    blocked: bool  # even the best route crosses No Travel conditions


def recommend(candidates: list[Candidate]) -> Recommendation:
    if not candidates:
        raise ValueError("no candidates to rank")
    ordered = sorted(candidates, key=lambda c: (rank_key(c.risk, c.travel_s), c.route_id))
    best = ordered[0]
    best_key = rank_key(best.risk, best.travel_s)
    comps = []
    for other in ordered[1:]:
        other_key = rank_key(other.risk, other.travel_s)
        crit, wv, ov = "tie", 0.0, 0.0
        for name, a, b in zip(CRITERIA, best_key, other_key):
            if a != b:
                crit, wv, ov = name, float(a), float(b)
                break
        comps.append(Comparison(other.route_id, crit, wv, ov))
    all_clear = all(c.risk.max_level <= RiskLevel.MODERATE for c in candidates)
    return Recommendation(
        ranking=tuple(c.route_id for c in ordered),
        recommended_id=best.route_id,
        comparisons=tuple(comps),
        all_clear=all_clear,
        blocked=best.risk.miles(RiskLevel.NO_TRAVEL) > 0,
    )
