import type { CheckpointDTO, Level, RouteDTO } from "./types";

/** Binary search: index i with xs[i] <= x < xs[i+1] (clamped). */
function bracket(xs: number[], x: number): number {
  let lo = 0;
  let hi = xs.length - 1;
  if (x <= xs[0]) return 0;
  if (x >= xs[hi]) return hi - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (xs[mid] <= x) lo = mid;
    else hi = mid;
  }
  return lo;
}

/** Compass bearing (degrees, 0 = north) from a to b, on a local flat projection. */
function bearingDeg(a: [number, number], b: [number, number]): number {
  const k = Math.cos(((a[1] + b[1]) / 2) * (Math.PI / 180));
  return ((Math.atan2((b[0] - a[0]) * k, b[1] - a[1]) * 180) / Math.PI + 360) % 360;
}

/** Heading of the road around vertex i, looking a few vertices ahead so the
 * truck icon doesn't jitter on tiny segments. */
function headingAt(g: [number, number][], i: number): number {
  const a = g[Math.max(0, Math.min(i, g.length - 2))];
  const b = g[Math.min(g.length - 1, Math.max(i, 0) + 3)];
  return bearingDeg(a, b);
}

/** A route's clock, split into driving and parked time. ``vertex_times`` are
 * wall-clock seconds and already include every HOS stop, so a stop sits
 * inside one segment of the display line; interpolating that segment by wall
 * time would make the truck creep along the road for the whole stop. Instead
 * positions are interpolated by *driving* time, which stands still while the
 * truck is parked. */
interface Timeline {
  stops: { start: number; end: number }[]; // wall-clock seconds after departure
  drive: number[]; // driving seconds completed at each vertex
}
const timelines = new WeakMap<RouteDTO, Timeline>();

function timelineOf(route: RouteDTO): Timeline {
  let tl = timelines.get(route);
  if (!tl) {
    const t0 = Date.parse(route.departure);
    const stops = route.stops
      .map((s) => ({ start: (Date.parse(s.start) - t0) / 1000, end: (Date.parse(s.end) - t0) / 1000 }))
      .sort((a, b) => a.start - b.start);
    tl = { stops, drive: [] };
    tl.drive = route.vertex_times.map((w) => drivingAt(tl!, w));
    timelines.set(route, tl);
  }
  return tl;
}

/** Driving seconds completed at wall-clock second ``w`` (constant while parked). */
function drivingAt(tl: Timeline, w: number): number {
  let parked = 0;
  for (const s of tl.stops) {
    if (w <= s.start) break;
    if (w < s.end) return s.start - parked;
    parked += s.end - s.start;
  }
  return w - parked;
}

/** Where the truck is ``seconds`` after departure (parked during HOS stops,
 * at the destination after arrival), and which way it is facing. */
export function positionAt(
  route: RouteDTO,
  seconds: number,
): { lon: number; lat: number; mile: number; arrived: boolean; parked: boolean; bearing: number } {
  const t = route.vertex_times;
  const g = route.geometry;
  // Times are whole seconds; half a second of slack absorbs float round-trips
  // such as Play stopping at (arrival / 3600) h, which × 3600 can land a hair
  // short of the arrival second.
  if (seconds >= t[t.length - 1] - 0.5) {
    const [lon, lat] = g[g.length - 1];
    return { lon, lat, mile: route.distance_mi, arrived: true, parked: false, bearing: headingAt(g, g.length - 4) };
  }
  if (seconds <= 0) return { lon: g[0][0], lat: g[0][1], mile: 0, arrived: false, parked: false, bearing: headingAt(g, 0) };
  const tl = timelineOf(route);
  const d = drivingAt(tl, seconds);
  const i = bracket(tl.drive, d);
  const span = tl.drive[i + 1] - tl.drive[i];
  const f = span > 0 ? Math.min(1, Math.max(0, (d - tl.drive[i]) / span)) : 0;
  return {
    lon: g[i][0] + f * (g[i + 1][0] - g[i][0]),
    lat: g[i][1] + f * (g[i + 1][1] - g[i][1]),
    mile: route.vertex_miles[i] + f * (route.vertex_miles[i + 1] - route.vertex_miles[i]),
    arrived: false,
    parked: tl.stops.some((s) => seconds >= s.start && seconds < s.end),
    bearing: headingAt(g, i),
  };
}

export function pointAtMile(route: RouteDTO, mile: number): [number, number] {
  const m = route.vertex_miles;
  const i = bracket(m, mile);
  const span = m[i + 1] - m[i];
  const f = span > 0 ? Math.min(1, Math.max(0, (mile - m[i]) / span)) : 0;
  const g = route.geometry;
  return [g[i][0] + f * (g[i + 1][0] - g[i][0]), g[i][1] + f * (g[i + 1][1] - g[i][1])];
}

/** Slice a route into the stretches "owned" by each checkpoint (half-way to
 * its neighbours — the same attribution the backend uses for miles), each
 * coloured by that checkpoint's level. */
export function riskSegments(route: RouteDTO, cps: CheckpointDTO[]): { coords: [number, number][]; level: Level | null; idx: number }[] {
  if (cps.length === 0) return [{ coords: route.geometry, level: null, idx: -1 }];
  const out: { coords: [number, number][]; level: Level | null; idx: number }[] = [];
  const m = route.vertex_miles;
  for (let k = 0; k < cps.length; k++) {
    const start = k === 0 ? 0 : (cps[k - 1].mile + cps[k].mile) / 2;
    const end = k === cps.length - 1 ? route.distance_mi : (cps[k].mile + cps[k + 1].mile) / 2;
    if (end <= start) continue;
    const coords: [number, number][] = [pointAtMile(route, start)];
    for (let i = bracket(m, start) + 1; i < m.length && m[i] < end; i++) coords.push(route.geometry[i]);
    coords.push(pointAtMile(route, end));
    out.push({ coords, level: cps[k].level, idx: k });
  }
  return out;
}

export function bounds(routes: RouteDTO[]): [[number, number], [number, number]] {
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (const r of routes)
    for (const [x, y] of r.geometry) {
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
  return [
    [minX, minY],
    [maxX, maxY],
  ];
}
