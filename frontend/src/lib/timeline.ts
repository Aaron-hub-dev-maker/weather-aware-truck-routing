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

/** Rough rendered width of a ruler label (10.5 px Overpass, bold for days). */
export function labelWidth(text: string): number {
  return text.length * 6.4 + 4;
}

const GAP_PX = 8; // clear space between two labels

/**
 * Ticks for a ruler that starts at ``start``, spans ``span`` hours and is
 * ``widthPx`` wide. The departure gets a lead label ("Tue 7 PM"); after it,
 * ticks fall on whole local hours that are multiples of the step, and each
 * local midnight is a major tick named for its day. Labels are then placed by
 * priority (midnights, the departure, then hours) and any label that would
 * overlap one already placed, or run off the right end, keeps its tick but
 * loses its text, so the ruler stays readable at any width.
 */
export function rulerTicks(start: Date, span: number, widthPx = 600): Tick[] {
  const step = tickStep(span);
  const t0 = start.getTime();
  const lead = start.getMinutes() === 0 ? `${dayFmt.format(start)} ${hourFmt.format(start)}` : leadFmt.format(start);
  const ticks: Tick[] = [{ h: 0, label: lead, kind: "lead" }];
  const t = new Date(t0);
  t.setMinutes(0, 0, 0);
  if (t.getTime() <= t0) t.setHours(t.getHours() + 1);
  while (t.getHours() % step !== 0) t.setHours(t.getHours() + 1);
  for (; ; t.setHours(t.getHours() + step)) {
    const h = (t.getTime() - t0) / 3_600_000;
    if (h > span + 1e-9) break;
    const midnight = t.getHours() === 0;
    ticks.push({ h, label: midnight ? dayFmt.format(t) : hourFmt.format(t), kind: midnight ? "major" : "minor" });
  }
  // the label's extent in px: the departure reads rightwards from its tick,
  // the others are centred on theirs
  const extent = (k: Tick): [number, number] => {
    const x = (k.h / span) * widthPx;
    const w = labelWidth(k.label);
    return k.kind === "lead" ? [x - 2, x - 2 + w] : [x - w / 2, x + w / 2];
  };
  const placed: [number, number][] = [];
  const rank = { major: 0, lead: 1, minor: 2 } as const;
  for (const k of [...ticks].sort((a, b) => rank[a.kind] - rank[b.kind] || a.h - b.h)) {
    const [l, r] = extent(k);
    const fits = r <= widthPx + 6 && placed.every(([pl, pr]) => r + GAP_PX <= pl || l >= pr + GAP_PX);
    if (fits) placed.push([l, r]);
    else k.label = "";
  }
  return ticks;
}
