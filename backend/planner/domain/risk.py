"""Weather risk classification — a direct, test-covered encoding of the
assessment's risk table and load rules.

Boundary interpretation (the table's ranges share endpoints, e.g. rain
"0.10–0.25" and "0.25–0.50"): every band is *lower-inclusive*, so a value that
sits exactly on a shared endpoint belongs to the more severe band. The only
exceptions are the "No Travel" columns for rain and snow, which the table
states as strict ``>`` (so exactly 1.00 in/hr rain is Severe, not No Travel),
while wind's "No Travel" is stated as ``≥55``.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from enum import IntEnum


class RiskLevel(IntEnum):
    LOW = 0
    MODERATE = 1
    HIGH = 2
    SEVERE = 3
    NO_TRAVEL = 4

    @property
    def label(self) -> str:
        return _LABELS[self]

    @property
    def key(self) -> str:
        return self.name.lower()


_LABELS = {
    RiskLevel.LOW: "Low",
    RiskLevel.MODERATE: "Moderate",
    RiskLevel.HIGH: "High",
    RiskLevel.SEVERE: "Severe",
    RiskLevel.NO_TRAVEL: "No Travel",
}

# Lower bounds of Moderate, High, Severe for each condition.
WIND_BOUNDS_MPH = (25.0, 35.0, 45.0)
WIND_NO_TRAVEL_MPH = 55.0  # inclusive (≥55)
RAIN_BOUNDS_IN_HR = (0.10, 0.25, 0.50)
RAIN_NO_TRAVEL_IN_HR = 1.00  # exclusive (>1.00)
SNOW_BOUNDS_IN_HR = (0.5, 1.0, 2.0)
SNOW_NO_TRAVEL_IN_HR = 3.0  # exclusive (>3.0)

# Load rules
HEAVY_LOAD_NO_TRAVEL_LB = 30_000  # 45–54 mph + >30,000 lb → No Travel
HEAVY_LOAD_SEVERE_LB = 40_000  # 35–44 mph + >40,000 lb → Severe


def _banded(value: float, bounds: tuple[float, float, float], no_travel: float, inclusive: bool) -> RiskLevel:
    if value >= no_travel if inclusive else value > no_travel:
        return RiskLevel.NO_TRAVEL
    if value >= bounds[2]:
        return RiskLevel.SEVERE
    if value >= bounds[1]:
        return RiskLevel.HIGH
    if value >= bounds[0]:
        return RiskLevel.MODERATE
    return RiskLevel.LOW


def classify_wind(mph: float) -> RiskLevel:
    return _banded(mph, WIND_BOUNDS_MPH, WIND_NO_TRAVEL_MPH, inclusive=True)


def classify_rain(in_per_hr: float) -> RiskLevel:
    return _banded(in_per_hr, RAIN_BOUNDS_IN_HR, RAIN_NO_TRAVEL_IN_HR, inclusive=False)


def classify_snow(in_per_hr: float) -> RiskLevel:
    return _banded(in_per_hr, SNOW_BOUNDS_IN_HR, SNOW_NO_TRAVEL_IN_HR, inclusive=False)


def apply_load_rules(wind_level: RiskLevel, load_lb: float) -> tuple[RiskLevel, str | None]:
    """Escalate a wind level for heavy loads. Returns the new level and the
    rule that fired (``None`` when no rule applies). ≥55 mph is already
    No Travel for any load via the wind table."""
    if wind_level == RiskLevel.SEVERE and load_lb > HEAVY_LOAD_NO_TRAVEL_LB:
        return RiskLevel.NO_TRAVEL, "45–54 mph wind with a load over 30,000 lb"
    if wind_level == RiskLevel.HIGH and load_lb > HEAVY_LOAD_SEVERE_LB:
        return RiskLevel.SEVERE, "35–44 mph wind with a load over 40,000 lb"
    return wind_level, None


@dataclass(frozen=True)
class Conditions:
    wind_mph: float
    rain_in_hr: float
    snow_in_hr: float
    gust_mph: float | None = None
    temp_f: float | None = None
    weather_code: int | None = None
    wind_dir_deg: float | None = None  # meteorological: where the wind blows *from*


@dataclass(frozen=True)
class Driver:
    """One condition's contribution to a checkpoint's risk."""

    factor: str  # "wind" | "rain" | "snow"
    level: RiskLevel
    detail: str


@dataclass(frozen=True)
class Assessment:
    level: RiskLevel
    drivers: tuple[Driver, ...] = field(default_factory=tuple)
    load_rule: str | None = None

    @property
    def primary(self) -> tuple[Driver, ...]:
        """Drivers responsible for the final level."""
        return tuple(d for d in self.drivers if d.level == self.level)


def assess(c: Conditions, load_lb: float) -> Assessment:
    base_wind = classify_wind(c.wind_mph)
    wind, rule = apply_load_rules(base_wind, load_lb)
    rain = classify_rain(c.rain_in_hr)
    snow = classify_snow(c.snow_in_hr)

    wind_detail = f"Wind {c.wind_mph:.0f} mph"
    if rule:
        wind_detail += f" + {load_lb:,.0f} lb load ({base_wind.label} → {wind.label})"
    drivers = (
        Driver("wind", wind, wind_detail),
        Driver("rain", rain, f"Rain {c.rain_in_hr:.2f} in/hr"),
        Driver("snow", snow, f"Snow {c.snow_in_hr:.2f} in/hr"),
    )
    return Assessment(level=max(wind, rain, snow), drivers=drivers, load_rule=rule)


# ---------------------------------------------------------------------------
# Continuous score (heatmap only)
# ---------------------------------------------------------------------------
# floor(score) always equals the discrete level, so the heatmap colour ramp
# agrees exactly with checkpoint classifications while still shading smoothly
# inside a band.

_BAND_TOP = 0.999


def _continuous(value: float, edges: tuple[float, ...], level: RiskLevel) -> float:
    """``edges`` = (0, moderate, high, severe, no_travel)."""
    if level == RiskLevel.NO_TRAVEL:
        return 4.0
    lo, hi = edges[level], edges[level + 1]
    frac = 0.0 if hi <= lo else (value - lo) / (hi - lo)
    return level + max(0.0, min(_BAND_TOP, frac))


def continuous_score(c: Conditions, load_lb: float) -> float:
    wind_level = classify_wind(c.wind_mph)
    adj_level, _ = apply_load_rules(wind_level, load_lb)
    wind = _continuous(c.wind_mph, (0.0, *WIND_BOUNDS_MPH, WIND_NO_TRAVEL_MPH), wind_level)
    if adj_level > wind_level:
        # Shift into the escalated band but keep the in-band shading.
        wind = 4.0 if adj_level == RiskLevel.NO_TRAVEL else adj_level + (wind - wind_level)
    rain = _continuous(c.rain_in_hr, (0.0, *RAIN_BOUNDS_IN_HR, RAIN_NO_TRAVEL_IN_HR), classify_rain(c.rain_in_hr))
    snow = _continuous(c.snow_in_hr, (0.0, *SNOW_BOUNDS_IN_HR, SNOW_NO_TRAVEL_IN_HR), classify_snow(c.snow_in_hr))
    return round(max(wind, rain, snow), 3)
