import json
import logging
from datetime import UTC, datetime

import httpx
from django.conf import settings
from django.http import StreamingHttpResponse
from rest_framework.renderers import BaseRenderer, JSONRenderer
from rest_framework.response import Response
from rest_framework.throttling import AnonRateThrottle
from rest_framework.views import APIView

from .domain.models import Place
from .pipeline import PlanRequest, plan_events
from .providers import geocoding
from .providers.errors import NoRouteError, ProviderError
from .providers.weather import OpenMeteoClient
from .serializers import PlanRequestSerializer

log = logging.getLogger(__name__)

# One pooled client for the process: keeps TLS connections to upstream APIs warm.
_http = httpx.Client(
    limits=httpx.Limits(max_connections=48, max_keepalive_connections=16),
    timeout=httpx.Timeout(30.0, connect=10.0),
    follow_redirects=True,
)


def http_client() -> httpx.Client:
    return _http


def weather_client() -> OpenMeteoClient:
    return OpenMeteoClient(
        http_client(), [settings.OPEN_METEO_URL, settings.OPEN_METEO_FALLBACK_URL], settings.OPEN_METEO_API_KEY
    )


class NdjsonRenderer(BaseRenderer):
    """Lets clients ask for ``application/x-ndjson``; error payloads are then
    rendered as a single JSON line."""

    media_type = "application/x-ndjson"
    format = "ndjson"
    charset = "utf-8"

    def render(self, data, accepted_media_type=None, renderer_context=None):
        return (json.dumps(data, separators=(",", ":")) + "\n").encode()


class PlanThrottle(AnonRateThrottle):
    scope = "plan"


class GeocodeThrottle(AnonRateThrottle):
    scope = "geocode"


class HealthView(APIView):
    def get(self, request):
        return Response(
            {
                "status": "ok",
                "routing_provider": "tomtom" if settings.TOMTOM_API_KEY else "osrm",
                "time": datetime.now(UTC).isoformat(),
            }
        )


class GeocodeView(APIView):
    throttle_classes = [GeocodeThrottle]

    def get(self, request):
        q = request.query_params.get("q", "")[:120]
        try:
            results = geocoding.search(http_client(), q)
        except ProviderError as exc:
            return Response({"error": exc.message}, status=502)
        return Response({"results": results})


def _error_event(exc: Exception) -> dict:
    if isinstance(exc, NoRouteError):
        return {"type": "error", "code": "no_route", "message": exc.message}
    if isinstance(exc, ProviderError):
        return {"type": "error", "code": f"{exc.provider}_unavailable", "message": exc.message}
    log.exception("plan failed")
    return {"type": "error", "code": "internal", "message": "Something went wrong while planning this trip."}


class PlanView(APIView):
    """POST a trip; returns NDJSON events (default) or one JSON document
    with ``?stream=0``."""

    throttle_classes = [PlanThrottle]
    renderer_classes = [JSONRenderer, NdjsonRenderer]

    def post(self, request):
        ser = PlanRequestSerializer(data=request.data)
        if not ser.is_valid():
            return Response({"error": "invalid_request", "fields": ser.errors}, status=400)
        v = ser.validated_data
        req = PlanRequest(
            origin=Place(**v["origin"]),
            destination=Place(**v["destination"]),
            departure=v["departure"],
            load_lb=float(v["load_weight_lb"]),
            hos=v["hos"],
        )
        events = plan_events(req, http_client(), weather_client())

        if request.query_params.get("stream") == "0":
            doc: dict = {}
            try:
                for ev in events:
                    kind = ev.pop("type")
                    if kind != "progress":
                        doc[kind] = ev
            except Exception as exc:  # noqa: BLE001 — mapped to a typed error payload
                err = _error_event(exc)
                status = 422 if err["code"] == "no_route" else 502 if err["code"] != "internal" else 500
                return Response(err, status=status)
            return Response(doc)

        def stream():
            try:
                for ev in events:
                    yield json.dumps(ev, separators=(",", ":")) + "\n"
            except Exception as exc:  # noqa: BLE001
                yield json.dumps(_error_event(exc)) + "\n"

        resp = StreamingHttpResponse(stream(), content_type="application/x-ndjson")
        resp["Cache-Control"] = "no-store"
        resp["X-Accel-Buffering"] = "no"
        return resp
