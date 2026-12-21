class ProviderError(Exception):
    """An upstream API (routing, weather, geocoding) failed or refused."""

    def __init__(self, provider: str, message: str):
        super().__init__(message)
        self.provider = provider
        self.message = message


class NoRouteError(ProviderError):
    """The routing provider could not connect origin and destination."""
