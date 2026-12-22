/**
 * Where an endpoint's name tag goes: on the side of the dot facing away from
 * the roads that leave (or reach) it, and never off the fitted view.
 */
export type Side = "right" | "left" | "above" | "below";
/** For tags above/below the dot: which way they extend from it. */
export type Align = "start" | "center" | "end";

const SIDE_BEARING: Record<Side, number> = { above: 0, right: 90, below: 180, left: 270 };
const ORDER: Side[] = ["right", "left", "below", "above"];
const CLEAR = 60; // degrees between a tag and the nearest road

/** Compass bearing (0 = north) from p to the first vertex ~9 km along the line. */
function heading(p: { lat: number; lon: number }, line: [number, number][], fromEnd: boolean): number | null {
  const k = Math.cos((p.lat * Math.PI) / 180);
  const n = line.length;
  for (let i = 0; i < n; i++) {
    const [lon, lat] = line[fromEnd ? n - 1 - i : i];
    const dx = (lon - p.lon) * k;
    const dy = lat - p.lat;
    if (dx * dx + dy * dy > 0.0065) return ((Math.atan2(dx, dy) * 180) / Math.PI + 360) % 360;
  }
  return null;
}

const gap = (a: number, b: number) => {
  const d = Math.abs(a - b) % 360;
  return Math.min(d, 360 - d);
};

export function tagSide(
  p: { lat: number; lon: number },
  isOrigin: boolean,
  routes: { geometry: [number, number][] }[],
): { side: Side; align: Align } {
  const bearings = routes.map((r) => heading(p, r.geometry, !isOrigin)).filter((b): b is number => b !== null);
  if (!bearings.length) return { side: "right", align: "center" };
  // The map fits the routes' bounds, so a tag pointing out of the box from
  // an endpoint on its west or east edge would run under the panel or off
  // the canvas; above and below always have the camera padding to spare.
  let west = Infinity;
  let east = -Infinity;
  for (const r of routes)
    for (const [lon] of r.geometry) {
      if (lon < west) west = lon;
      if (lon > east) east = lon;
    }
  const fx = east > west ? (p.lon - west) / (east - west) : 0.5;
  const allowed = ORDER.filter((s) => !(s === "left" && fx < 0.25) && !(s === "right" && fx > 0.85));
  // a tag above or below an edge endpoint extends inward, not off the edge
  const align: Align = fx < 0.25 ? "start" : fx > 0.75 ? "end" : "center";
  // the conventional order wins whenever its side is clear enough;
  // otherwise take whichever side has the most room
  let best = allowed[0];
  let bestGap = -1;
  for (const side of allowed) {
    const clearance = Math.min(...bearings.map((b) => gap(b, SIDE_BEARING[side])));
    if (clearance >= CLEAR) return { side, align };
    if (clearance > bestGap) {
      best = side;
      bestGap = clearance;
    }
  }
  return { side: best, align };
}
