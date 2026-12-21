from datetime import UTC, datetime, timedelta

from rest_framework import serializers

from .domain.geo import haversine_m

MAX_DEPARTURE_AHEAD = timedelta(days=7)
PAST_GRACE = timedelta(hours=1)
MIN_TRIP_M = 1_000
MAX_TRIP_M = 5_500_000  # roughly coast-to-coast-and-back; keeps forecast windows sane


class PlaceSerializer(serializers.Serializer):
    lat = serializers.FloatField(min_value=-90, max_value=90)
    lon = serializers.FloatField(min_value=-180, max_value=180)
    label = serializers.CharField(max_length=200, required=False, allow_blank=True, default="")


class PlanRequestSerializer(serializers.Serializer):
    origin = PlaceSerializer()
    destination = PlaceSerializer()
    departure = serializers.DateTimeField()
    load_weight_lb = serializers.IntegerField(min_value=0, max_value=200_000)
    hos = serializers.BooleanField(required=False, default=True)

    def validate_departure(self, value: datetime) -> datetime:
        if value.tzinfo is None:
            value = value.replace(tzinfo=UTC)
        now = datetime.now(UTC)
        if value < now - PAST_GRACE:
            raise serializers.ValidationError("Departure must be now or in the future.")
        if value > now + MAX_DEPARTURE_AHEAD:
            raise serializers.ValidationError("Forecasts are reliable only up to 7 days ahead.")
        # A departure a few minutes in the past means "now": plan from the
        # current time so the first ETAs and heatmap hour 0 aren't stale.
        return max(value, now)

    def validate(self, attrs):
        o, d = attrs["origin"], attrs["destination"]
        dist = haversine_m((o["lat"], o["lon"]), (d["lat"], d["lon"]))
        if dist < MIN_TRIP_M:
            raise serializers.ValidationError({"destination": "Origin and destination are the same place."})
        if dist > MAX_TRIP_M:
            raise serializers.ValidationError({"destination": "Trips longer than ~3,400 miles are not supported."})
        return attrs
