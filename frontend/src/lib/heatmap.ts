import { RAMPS, rampColor } from "./palette";
import type { HeatLayer, Heatmap } from "./types";

/**
 * Paint the corridor lattice for a (fractional) forecast hour into an RGBA
 * buffer of ``cols × rows`` pixels — one pixel per lattice node. The map
 * stretches this tiny image over the corridor with GPU bilinear filtering,
 * so the field looks smooth while each frame costs only a few hundred pixel
 * writes: that is what keeps the 0–48 h slider at 60 fps.
 *
 * Values between whole hours are interpolated linearly in time.
 * Pixels outside the corridor stay transparent; their RGB is set to the
 * ramp's base colour so bilinear filtering fades edges instead of darkening.
 */
export function paintHeatmap(h: Heatmap, layer: HeatLayer, hour: number, out: Uint8ClampedArray): Uint8ClampedArray {
  const { stops } = RAMPS[layer];
  const values = h[layer];
  const base = stops[0][1];
  for (let i = 0; i < out.length; i += 4) {
    out[i] = base[0];
    out[i + 1] = base[1];
    out[i + 2] = base[2];
    out[i + 3] = 0;
  }
  const H = h.hours;
  const clamped = Math.min(Math.max(hour, 0), H - 1);
  const h0 = Math.floor(clamped);
  const h1 = Math.min(h0 + 1, H - 1);
  const f = clamped - h0;
  for (let n = 0; n < h.nodes.length; n++) {
    const a = values[n * H + h0];
    const b = values[n * H + h1];
    if (a < 0 || b < 0) continue; // no forecast
    const v = a + f * (b - a);
    const c = rampColor(stops, v);
    const [row, col] = h.nodes[n];
    const p = (row * h.cols + col) * 4;
    out[p] = c[0];
    out[p + 1] = c[1];
    out[p + 2] = c[2];
    out[p + 3] = c[3];
  }
  return out;
}

/** Value of ``layer`` at the lattice node nearest to (lon, lat) — for the
 * hover read-out. Returns null outside the corridor. */
export function sampleNearest(h: Heatmap, layer: HeatLayer, hour: number, nodeIndex: number): number | null {
  const H = h.hours;
  const hh = Math.round(Math.min(Math.max(hour, 0), H - 1));
  const v = h[layer][nodeIndex * H + hh];
  return v < 0 ? null : v;
}

/** Smallest amount a layer counts as "there" (in/hr): drizzle, flurries. */
export const TRACE: Partial<Record<HeatLayer, number>> = { rain: 0.005, snow: 0.02 };

/** Highest value over the whole corridor at each forecast hour. */
export function maxByHour(h: Heatmap, layer: HeatLayer): Float32Array {
  const H = h.hours;
  const out = new Float32Array(H);
  const values = h[layer];
  for (let n = 0; n < h.nodes.length; n++)
    for (let t = 0; t < H; t++) {
      const v = values[n * H + t];
      if (v > out[t]) out[t] = v;
    }
  return out;
}

/**
 * Whether a precipitation layer has anything to draw at ``hour`` and, if
 * not, when it peaks. ``null`` for layers that always show something (risk,
 * wind). ``peak`` is null when the whole window stays below a trace.
 */
export function layerPresence(
  byHour: Float32Array,
  layer: HeatLayer,
  hour: number,
): { now: boolean; peak: { hour: number; value: number } | null } | null {
  const trace = TRACE[layer];
  if (trace == null || !byHour.length) return null;
  const a = byHour[Math.max(0, Math.min(byHour.length - 1, Math.floor(hour)))];
  const b = byHour[Math.max(0, Math.min(byHour.length - 1, Math.ceil(hour)))];
  let peak: { hour: number; value: number } | null = null;
  byHour.forEach((v, t) => {
    if (v >= trace && (!peak || v > peak.value)) peak = { hour: t, value: v };
  });
  return { now: Math.max(a, b) >= trace, peak };
}

/** Highest value anywhere in the corridor across all hours (legend hint). */
export function layerMax(h: Heatmap, layer: HeatLayer): number {
  let m = 0;
  for (const v of h[layer]) if (v > m) m = v;
  return m;
}
