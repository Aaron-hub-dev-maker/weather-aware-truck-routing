from datetime import UTC, datetime, timedelta

import pytest

from planner.domain import geo
from planner.domain.corridor import build_lattice
from planner.domain.hos import HOUR, drive_time_at_wall, plan_stops, wall_time
from planner.domain.models import build_route
from planner.domain.risk import RiskLevel
from planner.domain.sampling import checkpoint_miles, place_checkpoints, union_miles
from planner.domain.scoring import Candidate, RouteRisk, attribute_miles, find_hazards, recommend, score_route

L, M, H, S, N = RiskLevel.LOW, RiskLevel.MODERATE, RiskLevel.HIGH, RiskLevel.SEVERE, RiskLevel.NO_TRAVEL
DEP = datetime(2026, 12, 22, 12, tzinfo=UTC)


def straight_route(miles: float, mph: float = 60.0, n: int = 200):
    """A due-north route of ``miles`` length at constant speed."""
    end = geo.destination_point((35.0, -100.0), 0, miles * geo.METERS_PER_MILE)
    coords = [(35.0 + (end[0] - 35.0) * i / n, -100.0) for i in range(n + 1)]
    cum = geo.cumulative_distances(coords)
    durs = [(cum[i + 1] - cum[i]) / (mph * geo.METERS_PER_MILE / 3600) for i in range(n)]
    return build_route(route_id="A", provider="test", coords=coords, segment_durations=durs)


# ---------------------------------------------------------------- geometry
def test_haversine_known_distance():
    # Denver → Salt Lake City ≈ 371 mi great-circle
    d = geo.haversine_m((39.7392, -104.9903), (40.7608, -111.891)) / geo.METERS_PER_MILE
    assert d == pytest.approx(371, abs=3)


def test_point_at_distance_interpolates_and_clamps():
    coords = [(0.0, 0.0), (0.0, 1.0)]
    cum = geo.cumulative_distances(coords)
    mid = geo.point_at_distance(coords, cum, cum[-1] / 2)
    assert mid == pytest.approx((0.0, 0.5))
    assert geo.point_at_distance(coords, cum, -5) == coords[0]
    assert geo.point_at_distance(coords, cum, cum[-1] * 2) == coords[-1]


def test_simplify_keeps_endpoints_and_corners():
    coords = [(0, 0), (0, 1), (0, 2), (1, 2), (2, 2)]
    keep = geo.simplify_indices(coords, 0.01)
    assert keep == [0, 2, 4]


def test_mercator_round_trip():
    p = (39.7392, -104.9903)
    assert geo.from_mercator(*geo.to_mercator(p)) == pytest.approx(p, abs=1e-9)


def test_loop_free_indices_removes_spur_and_keeps_alignment():
    a, b, c, d = (0, 0), (0, 1), (1, 1), (0, 2)
    coords = [a, b, c, b, d]  # b → c → b is an out-and-back spur
    keep = geo.loop_free_indices(coords)
    assert [coords[i] for i in keep] == [a, b, d]
    assert keep == [0, 3, 4]  # consecutive kept indices differ by one after the cut


# ---------------------------------------------------------------- route timing
def test_truck_speed_cap_slows_fast_segments():
    fast = straight_route(100, mph=80)
    capped = build_route(
        route_id="A",
        provider="t",
        coords=fast.coords,
        segment_durations=[fast.cum_drive_s[i + 1] - fast.cum_drive_s[i] for i in range(len(fast.coords) - 1)],
        max_speed_mps=65 * geo.METERS_PER_MILE / 3600,
    )
    assert capped.drive_s / 3600 == pytest.approx(100 / 65, rel=1e-3)


def test_time_anchors_interpolate_linearly():
    r = straight_route(100)
    anchored = build_route(
        route_id="A", provider="t", coords=r.coords, time_anchors=[(r.distance_m / 2, 1800), (r.distance_m, 7200)]
    )
    assert anchored.drive_time_at(r.distance_m / 4) == pytest.approx(900, rel=1e-3)
    assert anchored.drive_time_at(r.distance_m * 0.75) == pytest.approx(4500, rel=1e-3)


# ---------------------------------------------------------------- HOS
def test_short_trip_has_no_stops():
    assert plan_stops(7.9 * HOUR) == []


def test_break_after_eight_hours_then_rest_after_eleven():
    stops = plan_stops(12 * HOUR)
    assert [(s.kind, s.drive_s / HOUR) for s in stops] == [("break", 8), ("rest", 11)]
    assert wall_time(12 * HOUR, stops) == pytest.approx((12 + 0.5 + 10) * HOUR)


def test_multi_day_cycle_repeats():
    stops = plan_stops(31 * HOUR)
    assert [(s.kind, s.drive_s / HOUR) for s in stops] == [("break", 8), ("rest", 11), ("break", 19), ("rest", 22), ("break", 30)]
    # arriving exactly when a break would start needs no break
    assert [s.kind for s in plan_stops(30 * HOUR)] == ["break", "rest", "break", "rest"]


def test_point_reached_exactly_at_stop_is_before_stop():
    stops = plan_stops(12 * HOUR)
    assert wall_time(8 * HOUR, stops) == 8 * HOUR


def test_drive_time_at_wall_is_flat_while_parked():
    stops = plan_stops(12 * HOUR)
    assert drive_time_at_wall(8.25 * HOUR, stops) == 8 * HOUR
    assert drive_time_at_wall(9 * HOUR, stops) == pytest.approx(8.5 * HOUR)


# ---------------------------------------------------------------- sampling
def test_checkpoint_miles_includes_destination():
    assert checkpoint_miles(63, 25) == [0, 25, 50, 63]
    assert checkpoint_miles(50, 25) == [0, 25, 50]
    assert checkpoint_miles(3, 10) == [0, 3]


def test_union_covers_every_interval():
    u = set(union_miles(120))
    for iv in (10, 25, 50):
        assert set(checkpoint_miles(120, iv)) <= u


def test_checkpoint_eta_uses_hos_stops():
    r = straight_route(720, mph=60)  # 12 h driving
    stops = plan_stops(r.drive_s)
    cps = place_checkpoints(r, [0, 240, 600, 720], DEP, stops)
    assert cps[0].eta == DEP
    assert cps[1].eta == DEP + timedelta(hours=4)
    # mile 600 = 10 h driving: after the 30-min break, before the 10 h rest
    assert cps[2].eta == pytest.approx(DEP + timedelta(hours=10.5), abs=timedelta(seconds=30))
    assert cps[3].eta == pytest.approx(DEP + timedelta(hours=22.5), abs=timedelta(seconds=30))


# ---------------------------------------------------------------- scoring
def test_attribute_miles_sums_to_route_length():
    miles = [0, 25, 50, 63]
    w = attribute_miles(miles)
    assert w == [12.5, 25, 19, 6.5]
    assert sum(w) == pytest.approx(63)


def test_score_route_mile_weighted():
    risk = score_route([0, 10, 20], [L, S, L])
    assert risk.miles(S) == 10 and risk.miles(L) == 10
    assert risk.avg_risk == pytest.approx(1.5)
    assert risk.max_level == S


def test_unknown_weather_is_excluded_not_counted_low():
    risk = score_route([0, 10, 20], [L, None, H])
    assert risk.unknown_miles == 10
    assert risk.avg_risk == pytest.approx(H * 5 / 10)


def test_hazards_merge_contiguous_high_segments():
    hz = find_hazards([0, 10, 20, 30, 40], [L, H, S, L, H])
    assert [(h.start_mile, h.end_mile, h.level) for h in hz] == [(5, 25, S), (35, 40, H)]


def _risk(nt=0.0, s=0.0, h=0.0, avg=0.0) -> RouteRisk:
    return RouteRisk({N: nt, S: s, H: h, M: 0.0, L: 100.0}, avg, S if s else L)


@pytest.mark.parametrize(
    "a,b,winner,criterion",
    [
        ((_risk(s=10), 100), (_risk(s=0, h=50), 999), "B", "severe_miles"),
        ((_risk(h=5), 100), (_risk(h=20), 50), "A", "high_miles"),
        ((_risk(avg=0.4), 100), (_risk(avg=0.2), 200), "B", "avg_risk"),
        ((_risk(), 3600), (_risk(), 3000), "B", "travel_time"),
        ((_risk(nt=1), 100), (_risk(s=500), 100), "B", "no_travel_miles"),
    ],
)
def test_recommendation_order(a, b, winner, criterion):
    rec = recommend([Candidate("A", *a), Candidate("B", *b)])
    assert rec.recommended_id == winner
    assert rec.comparisons[0].criterion == criterion


def test_float_noise_does_not_decide():
    rec = recommend([Candidate("A", _risk(avg=0.101), 100), Candidate("B", _risk(avg=0.104), 50)])
    assert rec.recommended_id == "B"  # avg ties at 2 dp → faster wins


def test_blocked_flag_when_best_route_has_no_travel():
    rec = recommend([Candidate("A", _risk(nt=3), 100), Candidate("B", _risk(nt=5), 100)])
    assert rec.blocked and rec.recommended_id == "A"


# ---------------------------------------------------------------- corridor
def test_lattice_stays_within_node_budget_and_covers_route():
    r = straight_route(800)
    lat = build_lattice([r.coords], r.distance_m)
    assert 0 < len(lat.nodes) <= 260
    lats = [n[2][0] for n in lat.nodes]
    assert min(lats) < r.coords[0][0] + 0.5 and max(lats) > r.coords[-1][0] - 0.5
    nw, se = lat.bounds()
    assert nw[0] > se[0] and nw[1] < se[1]


def test_unknown_miles_rank_as_high_not_as_safe():
    clear = RouteRisk({N: 0.0, S: 0.0, H: 0.0, M: 0.0, L: 100.0}, 0.0, L)
    unknown = RouteRisk({N: 0.0, S: 0.0, H: 0.0, M: 0.0, L: 50.0}, 0.0, L, unknown_miles=50.0)
    rec = recommend([Candidate("U", unknown, 50), Candidate("C", clear, 100)])
    assert rec.recommended_id == "C"
