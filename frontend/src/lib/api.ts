import { readNdjson } from "./ndjson";
import type { PlanEvent, Place, TripInput } from "./types";

export const API_URL = (import.meta.env.VITE_API_URL as string | undefined)?.replace(/\/$/, "") || "http://localhost:8000";

export class ApiError extends Error {
  code: string;
  fields?: Record<string, unknown>;
  constructor(code: string, message: string, fields?: Record<string, unknown>) {
    super(message);
    this.code = code;
    this.fields = fields;
  }
}

function fieldMessage(fields: Record<string, unknown>): string {
  for (const [key, val] of Object.entries(fields)) {
    const first = Array.isArray(val) ? val[0] : typeof val === "object" && val ? Object.values(val as object).flat()[0] : val;
    if (first) return `${key.replace(/_/g, " ")}: ${String(first)}`;
  }
  return "Please check the trip details.";
}

/** Stream a trip plan. Yields every event; throws ApiError on HTTP/validation errors. */
export async function* planTrip(input: TripInput, signal?: AbortSignal): AsyncGenerator<PlanEvent> {
  let resp: Response;
  try {
    resp = await fetch(`${API_URL}/api/plan`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/x-ndjson" },
      body: JSON.stringify(input),
      signal,
    });
  } catch (e) {
    if ((e as Error).name === "AbortError") throw e;
    throw new ApiError("network", "Can't reach the routing server. Check your connection and try again.");
  }
  if (!resp.ok) {
    let body: { error?: string; code?: string; message?: string; fields?: Record<string, unknown>; detail?: string } = {};
    try {
      body = await resp.json();
    } catch {
      /* non-JSON error page */
    }
    if (resp.status === 400 && body.fields) throw new ApiError("invalid", fieldMessage(body.fields), body.fields);
    if (resp.status === 429) throw new ApiError("throttled", "Too many plans in a minute — wait a moment and retry.");
    throw new ApiError(body.code ?? `http_${resp.status}`, body.message ?? body.detail ?? `Server error (${resp.status})`);
  }
  if (!resp.body) throw new ApiError("stream", "The server returned an empty response.");
  for await (const ev of readNdjson<PlanEvent>(resp.body)) {
    if (ev.type === "error") throw new ApiError(ev.code, ev.message);
    yield ev;
  }
}

export async function geocode(q: string, signal?: AbortSignal): Promise<Place[]> {
  const resp = await fetch(`${API_URL}/api/geocode?q=${encodeURIComponent(q)}`, { signal });
  if (!resp.ok) throw new ApiError("geocode", "Place search is unavailable right now.");
  const data = (await resp.json()) as { results: { label: string; lat: number; lon: number }[] };
  return data.results.map((r) => ({ label: r.label, lat: r.lat, lon: r.lon }));
}

/** Ping the API so a sleeping free-tier server starts waking up immediately. */
export async function health(signal?: AbortSignal): Promise<{ status: string; routing_provider: string }> {
  const resp = await fetch(`${API_URL}/api/health`, { signal, cache: "no-store" });
  if (!resp.ok) throw new ApiError("health", `Health check failed (${resp.status})`);
  return resp.json();
}
