import pytest

from planner.domain.risk import (
    Conditions,
    RiskLevel,
    apply_load_rules,
    assess,
    classify_rain,
    classify_snow,
    classify_wind,
    continuous_score,
)

L, M, H, S, N = RiskLevel.LOW, RiskLevel.MODERATE, RiskLevel.HIGH, RiskLevel.SEVERE, RiskLevel.NO_TRAVEL


@pytest.mark.parametrize(
    "mph,level",
    [(0, L), (24.9, L), (25, M), (34.9, M), (35, H), (44.9, H), (45, S), (54.9, S), (55, N), (80, N)],
)
def test_wind_bands(mph, level):
    assert classify_wind(mph) == level


@pytest.mark.parametrize(
    "rate,level",
    [(0, L), (0.099, L), (0.10, M), (0.249, M), (0.25, H), (0.499, H), (0.50, S), (1.00, S), (1.001, N), (2.5, N)],
)
def test_rain_bands(rate, level):
    assert classify_rain(rate) == level


@pytest.mark.parametrize(
    "rate,level",
    [(0, L), (0.49, L), (0.5, M), (0.99, M), (1.0, H), (1.99, H), (2.0, S), (3.0, S), (3.01, N)],
)
def test_snow_bands(rate, level):
    assert classify_snow(rate) == level


class TestLoadRules:
    def test_55_mph_is_no_travel_for_any_load(self):
        for load in (0, 10_000, 80_000):
            assert assess(Conditions(55, 0, 0), load).level == N

    @pytest.mark.parametrize("mph", [45, 50, 54.9])
    def test_45_54_mph_over_30k_is_no_travel(self, mph):
        assert assess(Conditions(mph, 0, 0), 30_001).level == N

    def test_45_54_mph_at_exactly_30k_stays_severe(self):
        assert assess(Conditions(50, 0, 0), 30_000).level == S

    @pytest.mark.parametrize("mph", [35, 40, 44.9])
    def test_35_44_mph_over_40k_is_severe(self, mph):
        assert assess(Conditions(mph, 0, 0), 40_001).level == S

    def test_35_44_mph_at_exactly_40k_stays_high(self):
        assert assess(Conditions(40, 0, 0), 40_000).level == H

    def test_35_44_mph_between_30k_and_40k_stays_high(self):
        assert assess(Conditions(40, 0, 0), 35_000).level == H

    def test_rules_do_not_touch_low_or_moderate_wind(self):
        assert apply_load_rules(M, 80_000) == (M, None)
        assert apply_load_rules(L, 80_000) == (L, None)

    def test_rule_reports_which_rule_fired(self):
        a = assess(Conditions(48, 0, 0), 45_000)
        assert a.load_rule and "30,000" in a.load_rule
        assert "Severe → No Travel" in a.primary[0].detail


def test_worst_condition_wins_and_drivers_explain_it():
    a = assess(Conditions(wind_mph=10, rain_in_hr=0.3, snow_in_hr=1.2), 20_000)
    assert a.level == H
    assert {d.factor for d in a.primary} == {"rain", "snow"}


def test_rain_and_snow_ignore_load():
    assert assess(Conditions(0, 0.6, 0), 80_000).level == S
    assert assess(Conditions(0, 0, 2.5), 0).level == S


class TestContinuousScore:
    @pytest.mark.parametrize(
        "cond,load",
        [
            (Conditions(0, 0, 0), 0),
            (Conditions(30, 0, 0), 0),
            (Conditions(40, 0, 0), 45_000),
            (Conditions(50, 0, 0), 35_000),
            (Conditions(5, 0.3, 0), 0),
            (Conditions(5, 0, 2.5), 0),
            (Conditions(60, 0, 0), 0),
            (Conditions(5, 1.0, 0), 0),
        ],
    )
    def test_floor_matches_discrete_level(self, cond, load):
        assert int(continuous_score(cond, load)) == int(assess(cond, load).level)

    def test_monotonic_in_wind(self):
        scores = [continuous_score(Conditions(w, 0, 0), 0) for w in range(0, 70)]
        assert scores == sorted(scores)
