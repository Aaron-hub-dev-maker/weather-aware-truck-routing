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
    // the lattice's outer ring has no neighbour to blend into, so it would end
    // in a hard straight line: fade it instead
    const edge = h.rows > 3 && h.cols > 3 && (row === 0 || col === 0 || row === h.rows - 1 || col === h.cols - 1);
    out[p + 3] = edge ? c[3] * 0.35 : c[3];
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

/** Per forecast hour: the highest value anywhere in the corridor, and how
 * many lattice points are at least a trace ("wet"). */
export interface LayerHours {
  max: Float32Array;
  wet: Uint16Array;
  nodes: number;
}

export function layerHours(h: Heatmap, layer: HeatLayer): LayerHours {
  const H = h.hours;
  const max = new Float32Array(H);
  const wet = new Uint16Array(H);
  const trace = TRACE[layer] ?? Infinity;
  const values = h[layer];
  for (let n = 0; n < h.nodes.length; n++)
    for (let t = 0; t < H; t++) {
      const v = values[n * H + t];
      if (v > max[t]) max[t] = v;
      if (v >= trace) wet[t]++;
    }
  return { max, wet, nodes: h.nodes.length };
}

/** Under this share of the corridor, precipitation is a few specks: there,
 * but easy to miss on the map. */
export const SCATTERED = 0.04;

/**
 * What a precipitation layer shows at ``hour``: "none", a few "scattered"
 * specks, or "shown"; and the hour with the most coverage (with its heaviest
 * value) to jump to. ``null`` for layers that always draw (risk, wind);
 * ``peak`` is null when the whole window stays below a trace.
 */
export function layerPresence(
  stats: LayerHours,
  layer: HeatLayer,
  hour: number,
): { state: "none" | "scattered" | "shown"; wet: number; value: number; peak: { hour: number; value: number } | null } | null {
  if (TRACE[layer] == null || !stats.wet.length) return null;
  const last = stats.wet.length - 1;
  const lo = Math.max(0, Math.min(last, Math.floor(hour)));
  const hi = Math.max(0, Math.min(last, Math.ceil(hour)));
  const wet = Math.max(stats.wet[lo], stats.wet[hi]);
  const value = Math.max(stats.max[lo], stats.max[hi]);
  let peak: { hour: number; value: number } | null = null;
  let best = 0;
  stats.wet.forEach((w, t) => {
    if (w > best || (w === best && w > 0 && peak && stats.max[t] > peak.value)) {
      best = w;
      peak = { hour: t, value: stats.max[t] };
    }
  });
  const state = wet === 0 ? "none" : wet < Math.max(3, stats.nodes * SCATTERED) ? "scattered" : "shown";
  return { state, wet, value, peak };
}

/** Highest value anywhere in the corridor across all hours (legend hint). */
export function layerMax(h: Heatmap, layer: HeatLayer): number {
  let m = 0;
  for (const v of h[layer]) if (v > m) m = v;
  return m;
}
