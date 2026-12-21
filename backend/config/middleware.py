from django.middleware.gzip import GZipMiddleware


class StreamingSafeGZipMiddleware(GZipMiddleware):
    """Gzip everything except NDJSON streams.

    Django's streaming gzip never flushes the zlib buffer, so small NDJSON
    events would sit in the compressor until the plan finished — defeating
    progressive rendering. Those responses pass through uncompressed.
    """

    def process_response(self, request, response):
        if response.get("Content-Type", "").startswith("application/x-ndjson"):
            return response
        return super().process_response(request, response)
