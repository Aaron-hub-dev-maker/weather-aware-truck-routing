import type { Heatmap } from "./types";

/**
 * Wind field + particle advection on the corridor lattice.
 *
 * The lattice is regular in Web Mercator and the map never rotates, so a
 * lattice coordinate (col, row) maps to screen pixels with a single linear
 * transform per frame (computed from two projected corners) — no per-particle
 * projection, which keeps ~1,000 particles well under a millisecond.
 */
export interface WindField {
  cols: number;
  rows: number;
  hours: number;
  /** node index for each (row * cols + col), or -1 outside the corridor */
  grid: Int32Array;
  /** per node × hour: unit motion vector in lattice space and speed (mph) */
  dx: Float32Array;
  dy: Float32Array;
  speed: Float32Array;
  nodes: [number, number][];
}

/** Build the field. Returns null if the payload carries no wind direction. */
export function buildWindField(h: Heatmap): WindField | null {
  if (!h.wdir || h.wdir.length !== h.wind.length) return null;
  const H = h.hours;
  const grid = new Int32Array(h.rows * h.cols).fill(-1);
  h.nodes.forEach(([r, c], i) => (grid[r * h.cols + c] = i));
  const n = h.nodes.length * H;
  const dx = new Float32Array(n);
  const dy = new Float32Array(n);
  const speed = new Float32Array(n);
  for (let k = 0; k < n; k++) {
    const dir = h.wdir[k];
    const s = h.wind[k];
    if (dir < 0 || s < 0) {
      speed[k] = -1;
      continue;
    }
    // meteorological "from" direction → motion toward (dir + 180°);
    // lattice rows grow southward, so moving north means decreasing row.
    const rad = (dir * Math.PI) / 180;
    dx[k] = -Math.sin(rad);
    dy[k] = Math.cos(rad);
    speed[k] = s;
  }
  return { cols: h.cols, rows: h.rows, hours: H, grid, dx, dy, speed, nodes: h.nodes };
}

export interface Sample {
  dx: number;
  dy: number;
  speed: number;
}

/** Bilinear sample at fractional lattice coords and fractional hour.
 * Returns null where no corridor node supports the point. */
export function sampleWind(f: WindField, col: number, row: number, hour: number, out: Sample): Sample | null {
  const c0 = Math.floor(col);
  const r0 = Math.floor(row);
  const fc = col - c0;
  const fr = row - r0;
  const H = f.hours;
  const hh = Math.min(Math.max(hour, 0), H - 1);
  const h0 = Math.floor(hh);
  const h1 = Math.min(h0 + 1, H - 1);
  const ft = hh - h0;
  let wsum = 0;
  let x = 0;
  let y = 0;
  let s = 0;
  for (let k = 0; k < 4; k++) {
    const c = c0 + (k & 1);
    const r = r0 + (k >> 1);
    if (c < 0 || r < 0 || c >= f.cols || r >= f.rows) continue;
    const node = f.grid[r * f.cols + c];
    if (node < 0) continue;
    const a = node * H + h0;
    const b = node * H + h1;
    if (f.speed[a] < 0 || f.speed[b] < 0) continue;
    const w = (k & 1 ? fc : 1 - fc) * (k >> 1 ? fr : 1 - fr);
    if (w <= 0) continue;
    x += w * (f.dx[a] * (1 - ft) + f.dx[b] * ft);
    y += w * (f.dy[a] * (1 - ft) + f.dy[b] * ft);
    s += w * (f.speed[a] * (1 - ft) + f.speed[b] * ft);
    wsum += w;
  }
  if (wsum < 0.25) return null;
  const len = Math.hypot(x, y) || 1;
  out.dx = x / len;
  out.dy = y / len;
  out.speed = s / wsum;
  return out;
}

export interface Particle {
  col: number;
  row: number;
  age: number;
  life: number;
}

export function spawn(f: WindField, p: Particle, rand: () => number = Math.random): Particle {
  const [r, c] = f.nodes[Math.floor(rand() * f.nodes.length)];
  p.col = c + (rand() - 0.5);
  p.row = r + (rand() - 0.5);
  p.age = 0;
  p.life = 60 + Math.floor(rand() * 80);
  return p;
}

/** Screen pixels a particle moves per frame at a given wind speed. */
export function pixelsPerFrame(mph: number): number {
  return 0.35 + mph * 0.055;
}
