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

/** Highest value anywhere in the corridor across all hours (legend hint). */
export function layerMax(h: Heatmap, layer: HeatLayer): number {
  let m = 0;
  for (const v of h[layer]) if (v > m) m = v;
  return m;
}
