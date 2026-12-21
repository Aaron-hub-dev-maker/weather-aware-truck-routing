// Files starting with "_" are not deployed as functions by Vercel.
export const UPSTREAM = "https://api.open-meteo.com/v1/forecast";

const ALLOWED = new Set([
  "latitude",
  "longitude",
  "hourly",
  "wind_speed_unit",
  "precipitation_unit",
  "temperature_unit",
  "timezone",
  "start_hour",
  "end_hour",
  "forecast_days",
]);
const MAX_LOCATIONS = 100;
const NUM = /^-?\d{1,3}(\.\d+)?$/;

export function buildUpstreamUrl(params: URLSearchParams): { url: string } | { error: string } {
  const out = new URLSearchParams();
  for (const [k, v] of params) {
    if (!ALLOWED.has(k)) return { error: `parameter not allowed: ${k}` };
    if (v.length > 4000) return { error: `parameter too long: ${k}` };
    out.set(k, v);
  }
  const lats = (out.get("latitude") ?? "").split(",");
  const lons = (out.get("longitude") ?? "").split(",");
  if (!lats[0] || lats.length !== lons.length) return { error: "latitude/longitude lists must be the same length" };
  if (lats.length > MAX_LOCATIONS) return { error: `at most ${MAX_LOCATIONS} locations` };
  if (![...lats, ...lons].every((x) => NUM.test(x))) return { error: "coordinates must be numbers" };
  return { url: `${UPSTREAM}?${out.toString()}` };
}
