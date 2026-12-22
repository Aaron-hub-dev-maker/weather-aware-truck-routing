/** The forecast timeline's hour ruler: what it spans and where its ticks go.
 * Hours are counted from the departure; labels are in the viewer's local time,
 * like every other clock in the app. */

export type Zoom = "trip" | "full";

export interface Tick {
  h: number; // hours after departure
  label: string; // "" for an unlabelled tick
  kind: "lead" | "major" | "minor"; // lead = departure, major = local midnight
}

/** Hours the timeline shows. "full" is the whole forecast window; "trip" is
 * departure until the last truck arrives (``end``), plus a little room after
 * so the arrival mark isn't on the edge, in whole hours. */
export function viewSpan(zoom: Zoom, end: number, maxHour: number): number {
  if (zoom === "full") return maxHour;
  return Math.min(maxHour, Math.max(2, Math.ceil(end + Math.max(0.75, end * 0.08))));
}

/** Hours between ticks: about 8–12 ticks whatever the span. */
export function tickStep(span: number): number {
  return span <= 8 ? 1 : span <= 16 ? 2 : span <= 30 ? 3 : 6;
}

const dayFmt = new Intl.DateTimeFormat("en-US", { weekday: "short" });
const hourFmt = new Intl.DateTimeFormat("en-US", { hour: "numeric" });
const leadFmt = new Intl.DateTimeFormat("en-US", { weekday: "short", hour: "numeric", minute: "2-digit" });

/**
 * Ticks for a ruler that starts at ``start`` and spans ``span`` hours. The
 * departure gets a lead label ("Tue 7 PM"); after it, ticks fall on whole
 * local hours that are multiples of the step, and each local midnight is a
 * major tick named for its day. A label too close to the departure's is
 * dropped so the two don't overlap (a midnight wins over the departure);
 * ``crowdFrac`` is that distance as a share of the ruler's width.
 */
export function rulerTicks(start: Date, span: number, crowdFrac = 0.12): Tick[] {
  const step = tickStep(span);
  const t0 = start.getTime();
  const lead = start.getMinutes() === 0 ? `${dayFmt.format(start)} ${hourFmt.format(start)}` : leadFmt.format(start);
  const ticks: Tick[] = [{ h: 0, label: lead, kind: "lead" }];
  const t = new Date(t0);
  t.setMinutes(0, 0, 0);
  if (t.getTime() <= t0) t.setHours(t.getHours() + 1);
  while (t.getHours() % step !== 0) t.setHours(t.getHours() + 1);
  const crowd = span * crowdFrac; // labels nearer than this to the departure collide
  for (; ; t.setHours(t.getHours() + step)) {
    const h = (t.getTime() - t0) / 3_600_000;
    if (h > span + 1e-9) break;
    const midnight = t.getHours() === 0;
    if (midnight) {
      if (h < crowd) ticks[0].label = "";
      ticks.push({ h, label: dayFmt.format(t), kind: "major" });
    } else {
      ticks.push({ h, label: h < crowd ? "" : hourFmt.format(t), kind: "minor" });
    }
  }
  return ticks;
}
