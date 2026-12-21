from django.http import JsonResponse
from django.urls import include, path


def root(_request):
    return JsonResponse({"service": "weather-aware-truck-routing", "api": "/api/health"})


urlpatterns = [
    path("", root),
    path("api/", include("planner.urls")),
]
