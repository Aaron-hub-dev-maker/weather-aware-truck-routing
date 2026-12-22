import type { HeatLayer, Level } from "./types";

/**
 * Risk colours, validated with the dataviz palette checker on the atlas paper
 * (#fbfbf2): adjacent colour-blind ΔE ≥ 13, normal-vision ΔE ≥ 16.8. The
 * yellow sits below 3:1 against paper, so every use carries relief: route
 * lines get an ink casing and every pill/label also says the level in text.
 */
export const LEVEL_COLOR: Record<Level, string> = {
  low: "#2a9d5c",
  moderate: "#d9b400",
  high: "#e8590c",
  severe: "#b3122e",
  no_travel: "#6f2dbd",
};

export const LEVEL_LABEL: Record<Level, string> = {
  low: "Low",
  moderate: "Moderate",
  high: "High",
  severe: "Severe",
  no_travel: "No Travel",
};

export const LEVEL_RANK: Record<Level, number> = { low: 0, moderate: 1, high: 2, severe: 3, no_travel: 4 };

export type RGBA = [number, number, number, number];
type Stop = [number, RGBA];

const hex = (h: string, a: number): RGBA => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16), a];

/** Heatmap ramps. Each layer's stops sit on the assessment's band edges, so a
 * colour on the map means the same thing as the matching checkpoint pill.
 * Alphas are tuned for a light paper map: low risk stays almost clear, but
 * any measurable rain or snow shows as a clear blue or violet wash, because
 * "is it raining there?" matters even below the Moderate band. */
export const RAMPS: Record<HeatLayer, { stops: Stop[]; unit: string; ticks: { v: number; label: string }[] }> = {
  risk: {
    unit: "level",
    stops: [
      [0, hex(LEVEL_COLOR.low, 0)],
      [0.6, hex(LEVEL_COLOR.low, 18)],
      [0.95, hex(LEVEL_COLOR.low, 55)],
      [1, hex(LEVEL_COLOR.moderate, 120)],
      [2, hex(LEVEL_COLOR.high, 150)],
      [3, hex(LEVEL_COLOR.severe, 170)],
      [4, hex(LEVEL_COLOR.no_travel, 190)],
    ],
    ticks: [
      { v: 0, label: "Low" },
      { v: 1, label: "Mod" },
      { v: 2, label: "High" },
      { v: 3, label: "Severe" },
      { v: 4, label: "No Travel" },
    ],
  },
  wind: {
    unit: "mph",
    stops: [
      [0, [61, 125, 147, 0]],
      [12, [61, 125, 147, 45]],
      [25, hex(LEVEL_COLOR.moderate, 120)],
      [35, hex(LEVEL_COLOR.high, 150)],
      [45, hex(LEVEL_COLOR.severe, 170)],
      [55, hex(LEVEL_COLOR.no_travel, 190)],
    ],
    ticks: [
      { v: 0, label: "0" },
      { v: 25, label: "25" },
      { v: 35, label: "35" },
      { v: 45, label: "45" },
      { v: 55, label: "55+" },
    ],
  },
  rain: {
    unit: "in/hr",
    stops: [
      [0, [96, 165, 250, 0]],
      [0.005, [96, 165, 250, 105]], // a trace: drizzle
      [0.05, [59, 130, 246, 130]],
      [0.1, [29, 78, 216, 150]], // Moderate band
      [0.25, hex(LEVEL_COLOR.high, 150)],
      [0.5, hex(LEVEL_COLOR.severe, 170)],
      [1.0, hex(LEVEL_COLOR.no_travel, 190)],
    ],
    ticks: [
      { v: 0, label: "0" },
      { v: 0.1, label: ".10" },
      { v: 0.25, label: ".25" },
      { v: 0.5, label: ".50" },
      { v: 1.0, label: "1.0+" },
    ],
  },
  snow: {
    unit: "in/hr",
    stops: [
      [0, [165, 180, 252, 0]],
      [0.02, [165, 180, 252, 115]], // flurries
      [0.2, [129, 140, 248, 135]],
      [0.5, [79, 70, 229, 150]], // Moderate band
      [1.0, hex(LEVEL_COLOR.high, 150)],
      [2.0, hex(LEVEL_COLOR.severe, 170)],
      [3.0, hex(LEVEL_COLOR.no_travel, 190)],
    ],
    ticks: [
      { v: 0, label: "0" },
      { v: 0.5, label: ".5" },
      { v: 1, label: "1" },
      { v: 2, label: "2" },
      { v: 3, label: "3+" },
    ],
  },
};

/** Sample a ramp at ``v`` (clamped), interpolating linearly between stops. */
export function rampColor(stops: Stop[], v: number): RGBA {
  if (v <= stops[0][0]) return stops[0][1];
  for (let i = 1; i < stops.length; i++) {
    const [x1, c1] = stops[i];
    if (v <= x1) {
      const [x0, c0] = stops[i - 1];
      const t = (v - x0) / (x1 - x0);
      return [c0[0] + t * (c1[0] - c0[0]), c0[1] + t * (c1[1] - c0[1]), c0[2] + t * (c1[2] - c0[2]), c0[3] + t * (c1[3] - c0[3])];
    }
  }
  return stops[stops.length - 1][1];
}

/** CSS gradient for a legend bar (opaque, so it reads on paper). */
export function rampCss(layer: HeatLayer): string {
  const { stops } = RAMPS[layer];
  const min = stops[0][0];
  const max = stops[stops.length - 1][0];
  const parts = stops.map(([v, c]) => `rgba(${c[0]},${c[1]},${c[2]},${Math.max(c[3], 90) / 255}) ${(((v - min) / (max - min)) * 100).toFixed(1)}%`);
  return `linear-gradient(90deg, ${parts.join(", ")})`;
}
