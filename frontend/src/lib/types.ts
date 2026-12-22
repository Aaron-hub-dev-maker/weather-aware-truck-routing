// Mirrors the Django API's NDJSON events (backend/planner/pipeline.py).

export type Level = "low" | "moderate" | "high" | "severe" | "no_travel";
export const LEVELS: Level[] = ["low", "moderate", "high", "severe", "no_travel"];
export type Interval = 10 | 25 | 50;
export const INTERVALS: Interval[] = [10, 25, 50];
export type HeatLayer = "risk" | "wind" | "rain" | "snow";

export interface Place {
  lat: number;
  lon: number;
  label: string;
}

export interface Stop {
  kind: "break" | "rest";
  mile: number;
  lat: number;
  lon: number;
  start: string;
  end: string;
  duration_s: number;
}

export interface RouteDTO {
  id: string;
  name: string;
  roads: string[];
  provider: "tomtom" | "osrm" | string;
  generated: boolean;
  distance_mi: number;
  drive_s: number;
  travel_s: number;
  traffic_delay_s: number;
  departure: string;
  arrival: string;
  geometry: [number, number][]; // [lon, lat]
  vertex_miles: number[];
  vertex_times: number[]; // seconds after departure, incl. HOS stops
  stops: Stop[];
}

export interface Conditions {
  wind_mph: number;
  gust_mph: number | null;
  rain_in_hr: number;
  snow_in_hr: number;
  temp_f: number | null;
  weather_code: number | null;
  wind_dir?: number | null;
}

export interface CheckpointDTO {
  mile: number;
  lat: number;
  lon: number;
  eta: string;
  level: Level | null;
  conditions: Conditions | null;
  drivers: { factor: "wind" | "rain" | "snow"; level: Level; detail: string }[];
  load_rule: string | null;
}

export interface Hazard {
  start_mile: number;
  end_mile: number;
  level: Level;
  eta_start: string;
  eta_end: string;
}

export interface RouteRisk {
  indices: number[];
  miles_by_level: Record<Level, number>;
  avg_risk: number;
  max_level: Level;
  hazards: Hazard[];
  unknown_mi: number;
}

export interface Recommendation {
  recommended_id: string;
  ranking: string[];
  headline: string;
  reasons: { other_id: string; criterion: string; text: string }[];
  all_clear: boolean;
  blocked: boolean;
}

export interface IntervalAnalysis {
  routes: Record<string, RouteRisk>;
  recommendation: Recommendation;
}

export interface AdvisorOption {
  shift_h: number;
  departure: string;
  route_id: string;
  no_travel_mi: number;
  severe_mi: number;
  high_mi: number;
  moderate_mi: number;
  travel_s: number;
  avg_risk: number;
  max_level: Level;
}

export interface Advisor {
  interval_mi: number;
  options: AdvisorOption[];
  suggestion: { shift_h: number; departure: string; route_id: string; message: string } | null;
}

export interface Heatmap {
  start: string;
  hours: number;
  cols: number;
  rows: number;
  corners: [number, number][];
  nodes: [number, number][];
  risk: number[];
  wind: number[];
  rain: number[];
  snow: number[];
  wdir?: number[]; // wind direction (deg, "from"); absent in older payloads
}

export type PlanEvent =
  | { type: "progress"; stage: string; message: string }
  | { type: "routes"; routing: { provider: string; cached: boolean; fallback_reason: string | null }; routes: RouteDTO[] }
  | { type: "analysis"; checkpoints: Record<string, CheckpointDTO[]>; intervals: Record<string, IntervalAnalysis> }
  | ({ type: "advisor" } & Advisor)
  | ({ type: "heatmap" } & Heatmap)
  | { type: "heatmap"; unavailable: true; message: string }
  | { type: "done"; timings_ms: Record<string, number>; weather_window: { start: string; hours: number } }
  | { type: "error"; code: string; message: string };

export interface TripInput {
  origin: Place;
  destination: Place;
  departure: string; // ISO, UTC
  load_weight_lb: number;
  hos: boolean;
}
