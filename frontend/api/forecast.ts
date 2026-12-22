/**
 * Vercel Function: a narrow relay to Open-Meteo's forecast endpoint.
 *
 * Why: free-tier hosts share outbound IPs, and Open-Meteo enforces its free
 * quota per IP — Render's shared egress can be exhausted by unrelated apps.
 * The Django API falls back to this relay (Vercel's egress pool rotates), and
 * Vercel's CDN caches identical requests for 15 minutes.
 *
 * It is deliberately not an open proxy: only the forecast endpoint, only a
 * whitelist of parameters, at most 100 locations per request.
 */
import { buildUpstreamUrl } from "./_forecast.js";

// Long multi-day requests can take Open-Meteo 10-20 s when it is busy: give the
// upstream 25 s (the API waits 30 s for this relay) and the function room for it.
export const maxDuration = 30;

export async function GET(request: Request): Promise<Response> {
  const built = buildUpstreamUrl(new URL(request.url).searchParams);
  if ("error" in built) {
    return Response.json({ error: true, reason: built.error }, { status: 400 });
  }
  let upstream: Response;
  let body: string;
  try {
    upstream = await fetch(built.url, {
      headers: { "User-Agent": "weather-aware-truck-routing/1.0" },
      signal: AbortSignal.timeout(25_000),
    });
    body = await upstream.text();
  } catch (e) {
    return Response.json(
      { error: true, reason: `upstream unavailable: ${(e as Error).name}` },
      { status: 502, headers: { "Cache-Control": "no-store" } },
    );
  }
  return new Response(body, {
    status: upstream.status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": upstream.ok ? "public, s-maxage=900, stale-while-revalidate=300" : "no-store",
    },
  });
}
