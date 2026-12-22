"""The trip-planning pipeline.

``plan_events`` is a generator of JSON-serialisable events so the API can
stream them (NDJSON): the map draws routes while weather is still loading,
then colours checkpoints, then fades in the heatmap.

    progress → routes → analysis → advisor → heatmap → done
"""

from __future__ import annotations

import logging
import time
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta

import httpx

from .domain.corridor import build_lattice
from .domain.geo import METERS_PER_MILE, simplify_indices
from .domain.hos import Stop, plan_stops, wall_time
from .domain.models import Checkpoint, Place, Route
from .domain.risk import Assessment, RiskLevel, assess, continuous_score
from .domain.sampling import SUPPORTED_INTERVALS_MI, checkpoint_miles, place_checkpoints, union_miles
from .domain.scoring import Candidate, Recommendation, RouteRisk, recommend, score_route
from .providers.errors import ProviderError
from .providers.routing import get_routes
from .providers.weather import HourlySeries, OpenMeteoClient, snap, window_for

log = logging.getLogger(__name__)

HEATMAP_HOURS = 48
ADVISOR_MAX_SHIFT_H = 24
ADVISOR_INTERVAL_MI = 25
ADVISOR_MIN_AVG_GAIN = 0.03  # mile-weighted level; ~1 Moderate mile in 33
DISPLAY_TOLERANCE_DEG = 0.0004  # ~40 m
CHECKPOINT_BUDGET = 320  # distinct forecast locations per plan (plus ≤220 heatmap nodes)
SNAP_STEPS = (0.05, 0.1, 0.15, 0.2, 0.3, 0.4, 0.5, 0.6)  # coarse steps keep coast-to-coast trips in budget
MIN_COVERAGE = 0.9  # fraction of checkpoints that must have a forecast


@dataclass(frozen=True)
class PlanRequest:
    origin: Place
    destination: Place
    departure: datetime  # tz-aware
    load_lb: float
    hos: bool = True


@dataclass
class RoutePlan:
    route: Route
    stops: list[Stop]
    checkpoints: list[Checkpoint]  # union of all intervals

    @property
    def total_mi(self) -> float:
        return self.route.distance_m / METERS_PER_MILE

    @property
    def travel_s(self) -> float:
        return wall_time(self.route.drive_s, self.stops)


def plan_events(req: PlanRequest, http: httpx.Client, weather: OpenMeteoClient) -> Iterator[dict]:
    t0 = time.perf_counter()
    timings: dict[str, int] = {}

    def mark(name: str) -> None:
        timings[name] = round((time.perf_counter() - t0) * 1000)

    yield {"type": "progress", "stage": "routing", "message": "Finding truck routes"}
    routes, routing_meta = get_routes(http, req.origin, req.destination, req.load_lb, req.departure)
    plans = []
    for r in routes:
        stops = plan_stops(r.drive_s) if req.hos else []
        miles = union_miles(r.distance_m / METERS_PER_MILE)
        plans.append(RoutePlan(r, stops, place_checkpoints(r, miles, req.departure, stops)))
    mark("routing")
    yield {
        "type": "routes",
        "routing": routing_meta,
        "routes": [serialize_route(p, req.departure) for p in plans],
    }

    # ---- weather: checkpoints and heatmap lattice in parallel -------------
    yield {"type": "progress", "stage": "weather", "message": "Sampling forecasts at each checkpoint ETA"}
    longest_h = max(p.travel_s for p in plans) / 3600
    start, hours = window_for(req.departure, max(HEATMAP_HOURS, longest_h + ADVISOR_MAX_SHIFT_H))
    raw_points = [(c.lat, c.lon) for p in plans for c in p.checkpoints]
    step = choose_snap(raw_points)
    lattice = build_lattice([p.route.coords for p in plans], max(p.route.distance_m for p in plans))
    grid_points = [n[2] for n in lattice.nodes]

    def key(c: Checkpoint) -> tuple[float, float]:
        return snap((c.lat, c.lon), step)

    pool = ThreadPoolExecutor(max_workers=2)
    try:
        cp_future = pool.submit(weather.fetch, [key(c) for p in plans for c in p.checkpoints], start, hours)
        grid_future = pool.submit(weather.fetch, grid_points, start, hours)

        series = cp_future.result()
        covered = sum(1 for p in plans for c in p.checkpoints if key(c) in series)
        if covered < MIN_COVERAGE * len(raw_points):
            raise ProviderError("weather", "The weather service is busy (rate limit). Please try again in a minute.")
        mark("weather")
        assessments = {p.route.id: [_assess(series.get(key(c)), c.eta, req.load_lb) for c in p.checkpoints] for p in plans}
        yield {
            "type": "analysis",
            "checkpoints": {
                p.route.id: [serialize_checkpoint(c, a) for c, a in zip(p.checkpoints, assessments[p.route.id])] for p in plans
            },
            "intervals": {str(iv): analyze_interval(plans, assessments, iv) for iv in SUPPORTED_INTERVALS_MI},
            "sampling": {"snap_deg": step, "forecast_points": len(set(map(key, (c for p in plans for c in p.checkpoints))))},
        }
        mark("analysis")

        yield {"type": "advisor", **departure_advisor(plans, series, req, key)}
        mark("advisor")

        # The heatmap is supporting context: if it fails, the plan still stands.
        try:
            grid_series = grid_future.result()
            yield {"type": "heatmap", **serialize_heatmap(lattice, grid_series, req)}
        except ProviderError as exc:
            log.warning("heatmap unavailable: %s", exc)
            yield {"type": "heatmap", "unavailable": True, "message": exc.message}
        mark("heatmap")
    finally:
        pool.shutdown(wait=False, cancel_futures=True)

    yield {"type": "done", "timings_ms": timings, "weather_window": {"start": _iso(start), "hours": hours}}


def choose_snap(points: list[tuple[float, float]]) -> float:
    """Finest forecast-grid snapping that keeps the number of distinct
    forecast locations within the per-plan budget (Open-Meteo bills each
    location as one call; free tier allows 600/min)."""
    for step in SNAP_STEPS:
        if len({snap(p, step) for p in points}) <= CHECKPOINT_BUDGET:
            return step
    return SNAP_STEPS[-1]


# --------------------------------------------------------------------------- analysis


def _assess(s: HourlySeries | None, eta: datetime, load_lb: float) -> tuple[Assessment | None, object]:
    if s is None:
        return None, None
    cond = s.at(eta)
    if cond is None:
        return None, None
    return assess(cond, load_lb), cond


def analyze_interval(plans: list[RoutePlan], assessments: dict, interval: int) -> dict:
    per_route: dict[str, dict] = {}
    candidates: list[Candidate] = []
    for p in plans:
        wanted = {round(m, 3) for m in checkpoint_miles(p.total_mi, interval)}
        idx = [i for i, c in enumerate(p.checkpoints) if round(c.mile, 3) in wanted]
        miles = [p.checkpoints[i].mile for i in idx]
        levels = [assessments[p.route.id][i][0].level if assessments[p.route.id][i][0] else None for i in idx]
        risk = score_route(miles, levels)
        candidates.append(Candidate(p.route.id, risk, p.travel_s))
        per_route[p.route.id] = serialize_risk(risk, idx, p)
    rec = recommend(candidates)
    return {"routes": per_route, "recommendation": serialize_recommendation(rec, {c.route_id: c for c in candidates})}


def departure_advisor(plans: list[RoutePlan], series: dict, req: PlanRequest, key=None) -> dict:
    """Re-score every route for departures 0–24 h later using the same
    forecasts. Driving times are held constant (traffic changes ignored)."""
    options = []
    for shift in range(ADVISOR_MAX_SHIFT_H + 1):
        delta = timedelta(hours=shift)
        cands = []
        complete = True
        for p in plans:
            wanted = {round(m, 3) for m in checkpoint_miles(p.total_mi, ADVISOR_INTERVAL_MI)}
            miles, levels = [], []
            for c in p.checkpoints:
                if round(c.mile, 3) not in wanted:
                    continue
                s = series.get(key(c) if key else snap((c.lat, c.lon)))
                cond = s.at(c.eta + delta) if s else None
                if cond is None:
                    complete = False
                    break
                miles.append(c.mile)
                levels.append(assess(cond, req.load_lb).level)
            if not complete:
                break
            cands.append(Candidate(p.route.id, score_route(miles, levels), p.travel_s))
        if not complete:
            break
        rec = recommend(cands)
        best = next(c for c in cands if c.route_id == rec.recommended_id)
        options.append(
            {
                "shift_h": shift,
                "departure": _iso(req.departure + delta),
                "route_id": best.route_id,
                "no_travel_mi": round(best.risk.miles(RiskLevel.NO_TRAVEL), 1),
                "severe_mi": round(best.risk.miles(RiskLevel.SEVERE), 1),
                "high_mi": round(best.risk.miles(RiskLevel.HIGH), 1),
                "moderate_mi": round(best.risk.miles(RiskLevel.MODERATE), 1),
                "travel_s": round(best.travel_s),
                "avg_risk": round(best.risk.avg_risk, 2),
                "max_level": best.risk.max_level.key,
            }
        )
    suggestion = None
    if options:
        now = options[0]

        def k(o):  # the recommendation criteria, in order
            return (o["no_travel_mi"], o["severe_mi"], o["high_mi"], o["avg_risk"])

        best = min(options, key=lambda o: (k(o), o["shift_h"]))
        better = k(best)[:3] < k(now)[:3] or (
            k(best)[:3] == k(now)[:3] and now["avg_risk"] - best["avg_risk"] >= ADVISOR_MIN_AVG_GAIN
        )
        if best["shift_h"] > 0 and better:
            suggestion = {
                "shift_h": best["shift_h"],
                "departure": best["departure"],
                "route_id": best["route_id"],
                "message": _advice_message(now, best),
            }
    return {"interval_mi": ADVISOR_INTERVAL_MI, "options": options, "suggestion": suggestion}


def _advice_message(now: dict, best: dict) -> str:
    saved = []
    for key, label in (("no_travel_mi", "No Travel"), ("severe_mi", "Severe"), ("high_mi", "High"), ("moderate_mi", "Moderate")):
        diff = now[key] - best[key]
        if diff > 0.5:
            saved.append(f"{diff:.0f} mi of {label}")
    what = ", ".join(saved[:2]) if saved else "some weather risk"
    msg = f"Leaving {best['shift_h']} h later avoids {what}"
    if best["route_id"] != now["route_id"]:
        msg += f" (on Route {best['route_id']})"
    return msg + "."


# --------------------------------------------------------------------------- serialisation


def _iso(dt: datetime) -> str:
    return dt.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


def serialize_route(p: RoutePlan, departure: datetime) -> dict:
    r = p.route
    keep = simplify_indices(r.coords, DISPLAY_TOLERANCE_DEG)
    geometry = [[round(r.coords[i][1], 5), round(r.coords[i][0], 5)] for i in keep]
    vertex_miles = [round(r.cum_dist_m[i] / METERS_PER_MILE, 2) for i in keep]
    vertex_times = [round(wall_time(r.cum_drive_s[i], p.stops)) for i in keep]
    stops = []
    for s in p.stops:
        # locate the stop where that much driving is complete
        d = _distance_at_drive(r, s.drive_s)
        lat, lon = r.point_at(d)
        stops.append(
            {
                "kind": s.kind,
                "mile": round(d / METERS_PER_MILE, 1),
                "lat": round(lat, 5),
                "lon": round(lon, 5),
                "start": _iso(departure + timedelta(seconds=s.wall_start_s)),
                "end": _iso(departure + timedelta(seconds=s.wall_end_s)),
                "duration_s": s.duration_s,
            }
        )
    return {
        "id": r.id,
        "name": r.name,
        "roads": r.roads,
        "provider": r.provider,
        "generated": r.is_generated_alternative,
        "distance_mi": round(r.distance_m / METERS_PER_MILE, 1),
        "drive_s": round(r.drive_s),
        "travel_s": round(p.travel_s),
        "traffic_delay_s": round(r.traffic_delay_s),
        "departure": _iso(departure),
        "arrival": _iso(departure + timedelta(seconds=p.travel_s)),
        "geometry": geometry,
        "vertex_miles": vertex_miles,
        "vertex_times": vertex_times,
        "stops": stops,
    }


def _distance_at_drive(r: Route, drive_s: float) -> float:
    from .domain.geo import interpolate_series

    return interpolate_series(r.cum_drive_s, r.cum_dist_m, drive_s)


def serialize_checkpoint(c: Checkpoint, assessed: tuple) -> dict:
    a, cond = assessed
    out = {"mile": round(c.mile, 2), "lat": round(c.lat, 5), "lon": round(c.lon, 5), "eta": _iso(c.eta)}
    if a is None:
        out.update({"level": None, "conditions": None, "drivers": [], "load_rule": None})
        return out
    out.update(
        {
            "level": a.level.key,
            "conditions": {
                "wind_mph": round(cond.wind_mph, 1),
                "gust_mph": None if cond.gust_mph is None else round(cond.gust_mph, 1),
                "wind_dir": None if cond.wind_dir_deg is None else round(cond.wind_dir_deg),
                "rain_in_hr": round(cond.rain_in_hr, 3),
                "snow_in_hr": round(cond.snow_in_hr, 3),
                "temp_f": None if cond.temp_f is None else round(cond.temp_f, 1),
                "weather_code": cond.weather_code if cond.weather_code is not None and cond.weather_code >= 0 else None,
            },
            "drivers": [{"factor": d.factor, "level": d.level.key, "detail": d.detail} for d in a.drivers],
            "load_rule": a.load_rule,
        }
    )
    return out


def serialize_risk(risk: RouteRisk, indices: list[int], p: RoutePlan) -> dict:
    hazards = []
    for h in risk.hazards:
        cps = [p.checkpoints[indices[i]] for i in h.checkpoint_indices]
        hazards.append(
            {
                "start_mile": h.start_mile,
                "end_mile": h.end_mile,
                "level": h.level.key,
                "eta_start": _iso(cps[0].eta),
                "eta_end": _iso(cps[-1].eta),
            }
        )
    return {
        "indices": indices,
        "miles_by_level": {lvl.key: round(v, 1) for lvl, v in risk.miles_by_level.items()},
        "avg_risk": round(risk.avg_risk, 2),
        "max_level": risk.max_level.key,
        "hazards": hazards,
        "unknown_mi": round(risk.unknown_miles, 1),
    }


def _dur(seconds: float) -> str:
    seconds = abs(seconds)
    h, m = divmod(round(seconds / 60), 60)
    return f"{h}h {m:02d}m" if h else f"{m} min"  # the same format as the cards (format.ts)


def serialize_recommendation(rec: Recommendation, cands: dict[str, Candidate]) -> dict:
    best = cands[rec.recommended_id]
    reasons = []
    for comp in rec.comparisons:
        o = comp.other_id
        if comp.criterion == "no_travel_miles":
            text = f"avoids No Travel conditions ({comp.winner_value:.0f} mi vs {comp.other_value:.0f} mi on Route {o})"
        elif comp.criterion == "severe_miles":
            text = f"fewer Severe miles than Route {o} ({comp.winner_value:.0f} vs {comp.other_value:.0f})"
        elif comp.criterion == "high_miles":
            text = f"fewer High-risk miles than Route {o} ({comp.winner_value:.0f} vs {comp.other_value:.0f})"
        elif comp.criterion == "avg_risk":
            text = f"lower average risk than Route {o} ({comp.winner_value:.2f} vs {comp.other_value:.2f})"
        elif comp.criterion == "travel_time":
            text = f"as safe as Route {o} and {_dur(comp.other_value - comp.winner_value)} faster"
        else:
            text = f"identical to Route {o} on every criterion"
        reasons.append({"other_id": o, "criterion": comp.criterion, "text": text})

    if rec.blocked:
        headline = f"No route is safe right now — Route {best.route_id} crosses the least No Travel weather. Consider delaying."
    elif rec.all_clear:
        # "clear" only when there is nothing above Low; Moderate is drivable,
        # but the headline shouldn't promise more than the cards show
        clear = all(c.risk.max_level <= RiskLevel.LOW for c in cands.values())
        lead = "All routes look clear" if clear else "All routes are drivable"
        headline = f"{lead} — Route {best.route_id} is the fastest."
        if any(r["criterion"] != "travel_time" for r in reasons):
            headline = f"{lead} — Route {best.route_id} has the lowest weather risk."
        if not clear and best.risk.max_level == RiskLevel.MODERATE:
            headline += " Expect some Moderate weather."
    elif reasons:
        # Explain the choice against the *fastest* route — the one a driver
        # would take by default — and say what the safer choice costs.
        fastest = min(cands.values(), key=lambda c: c.travel_s)
        vs = next((r for r in reasons if r["other_id"] == fastest.route_id), reasons[0])
        headline = f"Route {best.route_id}: {vs['text']}"
        extra = best.travel_s - fastest.travel_s
        if fastest.route_id != best.route_id and extra >= 60:
            headline += f", for {_dur(extra)} more on the road"
        headline += "."
    else:
        headline = f"Route {best.route_id} is the only route found."
    return {
        "recommended_id": rec.recommended_id,
        "ranking": list(rec.ranking),
        "headline": headline,
        "reasons": reasons,
        "all_clear": rec.all_clear,
        "blocked": rec.blocked,
    }


def serialize_heatmap(lattice, grid_series: dict, req: PlanRequest) -> dict:
    """Flattened, node-major arrays: value[node * (H+1) + hour]."""
    hours = HEATMAP_HOURS + 1
    risk, wind, rain, snow, wdir = [], [], [], [], []
    for _, _, p in lattice.nodes:
        s = grid_series.get(p)
        for h in range(hours):
            cond = s.at(req.departure + timedelta(hours=h)) if s else None
            if cond is None:
                risk.append(-1)
                wind.append(-1)
                rain.append(-1)
                snow.append(-1)
                wdir.append(-1)
                continue
            risk.append(round(continuous_score(cond, req.load_lb), 2))
            wind.append(round(cond.wind_mph))
            rain.append(round(cond.rain_in_hr, 3))
            snow.append(round(cond.snow_in_hr, 3))
            wdir.append(-1 if cond.wind_dir_deg is None else round(cond.wind_dir_deg))
    nw, se = lattice.bounds()
    return {
        "start": _iso(req.departure),
        "hours": hours,
        "cols": lattice.cols,
        "rows": lattice.rows,
        # MapLibre image-source corner order: TL, TR, BR, BL as [lon, lat]
        "corners": [[nw[1], nw[0]], [se[1], nw[0]], [se[1], se[0]], [nw[1], se[0]]],
        "nodes": [[r, c] for r, c, _ in lattice.nodes],
        "risk": risk,
        "wind": wind,
        "rain": rain,
        "snow": snow,
        # wind direction in degrees (from), for the animated wind particles
        "wdir": wdir,
    }
