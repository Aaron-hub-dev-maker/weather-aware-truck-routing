import type { CheckpointDTO, Heatmap, IntervalAnalysis, PlanEvent, RouteDTO } from "../lib/types";

export const DEP = "2026-12-22T12:00:00Z";

/** Straight 100-mile route due east, 10 vertices, 1 mile/minute. */
export function route(id: string, overrides: Partial<RouteDTO> = {}): RouteDTO {
  const n = 10;
  const geometry: [number, number][] = Array.from({ length: n + 1 }, (_, i) => [-100 + i * 0.2, 40]);
  return {
    id,
    name: `via I-${id}0`,
    roads: [`I-${id}0`],
    provider: "tomtom",
    generated: false,
    distance_mi: 100,
    drive_s: 6000,
    travel_s: 6000,
    traffic_delay_s: 0,
    departure: DEP,
    arrival: "2026-12-22T13:40:00Z",
    geometry,
    vertex_miles: geometry.map((_, i) => i * 10),
    vertex_times: geometry.map((_, i) => i * 600),
    stops: [],
    ...overrides,
  };
}

export function cp(mile: number, level: CheckpointDTO["level"] = "low", wind = 10): CheckpointDTO {
  return {
    mile,
    lat: 40,
    lon: -100 + mile * 0.02,
    eta: new Date(Date.parse(DEP) + mile * 60_000).toISOString(),
    level,
    conditions: { wind_mph: wind, gust_mph: wind * 1.4, rain_in_hr: 0, snow_in_hr: 0, temp_f: 30, weather_code: 3 },
    drivers: [{ factor: "wind", level: level ?? "low", detail: `Wind ${wind} mph` }],
    load_rule: null,
  };
}

export function heatmap(values: number[], hours = 3): Heatmap {
  // 2×2 lattice, all 4 nodes present; `values` = per-node constant risk
  return {
    start: DEP,
    hours,
    cols: 2,
    rows: 2,
    corners: [
      [-101, 41],
      [-99, 41],
      [-99, 39],
      [-101, 39],
    ],
    nodes: [
      [0, 0],
      [0, 1],
      [1, 0],
      [1, 1],
    ],
    risk: values.flatMap((v) => Array(hours).fill(v)),
    wind: values.flatMap(() => Array(hours).fill(10)),
    rain: values.flatMap(() => Array(hours).fill(0)),
    snow: values.flatMap(() => Array(hours).fill(0)),
  };
}

export function analysis(recommended: string, ids: string[]): Record<string, IntervalAnalysis> {
  const make = (): IntervalAnalysis => ({
    routes: Object.fromEntries(
      ids.map((id) => [
        id,
        {
          indices: [0, 1, 2],
          miles_by_level: { low: id === recommended ? 100 : 60, moderate: 0, high: id === recommended ? 0 : 40, severe: 0, no_travel: 0 },
          avg_risk: id === recommended ? 0 : 0.8,
          max_level: id === recommended ? "low" : "high",
          hazards: id === recommended ? [] : [{ start_mile: 25, end_mile: 75, level: "high", eta_start: DEP, eta_end: DEP }],
          unknown_mi: 0,
        },
      ]),
    ),
    recommendation: {
      recommended_id: recommended,
      ranking: [recommended, ...ids.filter((i) => i !== recommended)],
      headline: `Route ${recommended}: fewer High-risk miles.`,
      reasons: ids.filter((i) => i !== recommended).map((o) => ({ other_id: o, criterion: "high_miles", text: `fewer High-risk miles than Route ${o} (0 vs 40)` })),
      all_clear: false,
      blocked: false,
    },
  });
  return { "10": make(), "25": make(), "50": make() };
}

export function planEvents(): PlanEvent[] {
  const routes = [route("A"), route("B", { travel_s: 6600 })];
  return [
    { type: "progress", stage: "routing", message: "Finding truck routes" },
    { type: "routes", routing: { provider: "tomtom", cached: false, fallback_reason: null }, routes },
    { type: "progress", stage: "weather", message: "Sampling" },
    { type: "analysis", checkpoints: { A: [cp(0, "high", 40), cp(50, "high", 40), cp(100)], B: [cp(0), cp(50), cp(100)] }, intervals: analysis("B", ["A", "B"]) },
    { type: "advisor", interval_mi: 25, options: [], suggestion: null },
    { type: "heatmap", ...heatmap([0.5, 1.5, 2.5, 3.5]) },
    { type: "done", timings_ms: { routing: 900, weather: 2100, analysis: 2150, advisor: 2200, heatmap: 2600 }, weather_window: { start: DEP, hours: 72 } },
  ];
}

export function ndjsonResponse(events: unknown[], chunkSize = 37): Response {
  const text = events.map((e) => JSON.stringify(e)).join("\n") + "\n";
  const bytes = new TextEncoder().encode(text);
  const stream = new ReadableStream<Uint8Array>({
    start(ctrl) {
      for (let i = 0; i < bytes.length; i += chunkSize) ctrl.enqueue(bytes.slice(i, i + chunkSize));
      ctrl.close();
    },
  });
  return new Response(stream, { status: 200, headers: { "Content-Type": "application/x-ndjson" } });
}
