/**
 * Solar elevation (degrees) at a time and place — NOAA's simplified solar
 * position equations, accurate to well under a degree, plenty for shading
 * night hours on the forecast timeline.
 */
export function solarElevation(date: Date, lat: number, lon: number): number {
  const rad = Math.PI / 180;
  const jd = date.getTime() / 86_400_000 + 2440587.5;
  const n = jd - 2451545.0;
  const L = (280.46 + 0.9856474 * n) % 360;
  const g = ((357.528 + 0.9856003 * n) % 360) * rad;
  const lambda = (L + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * rad;
  const eps = (23.439 - 0.0000004 * n) * rad;
  const dec = Math.asin(Math.sin(eps) * Math.sin(lambda));
  const ra = Math.atan2(Math.cos(eps) * Math.sin(lambda), Math.cos(lambda));
  const gmst = (18.697374558 + 24.06570982441908 * n) % 24;
  const lst = ((gmst * 15 + lon) * rad) % (2 * Math.PI);
  const ha = lst - ra;
  const el = Math.asin(Math.sin(lat * rad) * Math.sin(dec) + Math.cos(lat * rad) * Math.cos(dec) * Math.cos(ha));
  return el / rad;
}

/** Contiguous night spans (sun below the horizon) within [start, start+hours],
 * as fractional hour offsets, sampled every 15 minutes. */
export function nightSpans(start: Date, hours: number, lat: number, lon: number): [number, number][] {
  const spans: [number, number][] = [];
  let open: number | null = null;
  for (let q = 0; q <= hours * 4; q++) {
    const h = q / 4;
    const night = solarElevation(new Date(start.getTime() + h * 3_600_000), lat, lon) < -0.833;
    if (night && open === null) open = h;
    if (!night && open !== null) {
      spans.push([open, h]);
      open = null;
    }
  }
  if (open !== null) spans.push([open, hours]);
  return spans;
}
