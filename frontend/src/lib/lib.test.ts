import { describe, expect, it } from "vitest";
import recorded from "../../e2e/fixtures/plan.ndjson?raw";
import { readNdjson } from "./ndjson";
import { paintHeatmap } from "./heatmap";
import { bounds, positionAt, riskSegments } from "./geometry";
import { fromQuery, toQuery } from "./share";
import { RAMPS, rampColor } from "./palette";
import { duration, miles, weatherText } from "./format";
import { cp, heatmap, route } from "../test/fixtures";

function streamOf(text: string, chunk = 3): ReadableStream<Uint8Array> {
  const bytes = new TextEncoder().encode(text);
  return new ReadableStream({
    start(c) {
      for (let i = 0; i < bytes.length; i += chunk) c.enqueue(bytes.slice(i, i + chunk));
      c.close();
    },
  });
}

describe("readNdjson", () => {
  it("parses objects split across chunks, including multi-byte chars", async () => {
    const out = [];
    for await (const o of readNdjson(streamOf('{"a":1}\n{"b":"→ snow ❄"}\n\n{"c":3}', 2))) out.push(o);
    expect(out).toEqual([{ a: 1 }, { b: "→ snow ❄" }, { c: 3 }]);
  });
});

describe("paintHeatmap", () => {
  it("colours nodes by value and interpolates between hours", () => {
    const h = heatmap([0, 1, 2, 4]);
    // make node 0 go 0 → 2 between hour 0 and 1
    h.risk[0] = 0;
    h.risk[1] = 2;
    const buf = new Uint8ClampedArray(2 * 2 * 4);
    paintHeatmap(h, "risk", 0.5, buf);
    const at = (n: number) => Array.from(buf.slice(n * 4, n * 4 + 4));
    expect(at(0)).toEqual(rampColor(RAMPS.risk.stops, 1).map(Math.round)); // halfway 0→2
    expect(at(3)[3]).toBeGreaterThan(at(1)[3]); // No Travel more opaque than Moderate
  });

  it("fades the lattice's outer ring so the field has no hard straight edge", () => {
    const nodes: [number, number][] = [];
    for (let r = 0; r < 5; r++) for (let c = 0; c < 5; c++) nodes.push([r, c]);
    const h = { hours: 1, rows: 5, cols: 5, nodes, risk: new Array(25).fill(3) } as never;
    const buf = paintHeatmap(h, "risk", 0, new Uint8ClampedArray(25 * 4));
    const alpha = (r: number, c: number) => buf[(r * 5 + c) * 4 + 3];
    expect(alpha(0, 2)).toBeLessThan(alpha(2, 2) * 0.5); // edge
    expect(alpha(2, 0)).toBeLessThan(alpha(2, 2) * 0.5);
    expect(alpha(1, 1)).toBe(alpha(2, 2)); // inside: full strength
  });

  it("leaves missing forecasts transparent", () => {
    const h = heatmap([1, 1, 1, 1]);
    h.risk.fill(-1, 0, h.hours);
    const buf = new Uint8ClampedArray(16);
    paintHeatmap(h, "risk", 0, buf);
    expect(buf[3]).toBe(0);
    expect(buf[7]).toBeGreaterThan(0);
  });

  it("clamps hours outside the forecast", () => {
    const h = heatmap([2, 2, 2, 2]);
    const a = paintHeatmap(h, "risk", 99, new Uint8ClampedArray(16));
    const b = paintHeatmap(h, "risk", h.hours - 1, new Uint8ClampedArray(16));
    expect(Array.from(a)).toEqual(Array.from(b));
  });
});

describe("geometry", () => {
  const r = route("A");
  it("positions the truck by elapsed time", () => {
    expect(positionAt(r, 0).mile).toBe(0);
    expect(positionAt(r, 900).mile).toBeCloseTo(15);
    const end = positionAt(r, 1e9);
    expect(end.arrived).toBe(true);
    expect(end.mile).toBe(100);
  });

  it("holds position while parked at an HOS stop", () => {
    const parked = route("A", { vertex_times: [0, 600, 1200, 1800, 2400, 3000, 3000 + 1800, 3600 + 1800, 4200 + 1800, 4800 + 1800, 5400 + 1800] });
    // between t=3000 and t=4800 the truck moves 10 miles in 1800 s → slowed, never backwards
    const a = positionAt(parked, 3000).mile;
    const b = positionAt(parked, 3900).mile;
    expect(b).toBeGreaterThanOrEqual(a);
  });

  it("splits the route into checkpoint-owned stretches covering it exactly", () => {
    const segs = riskSegments(r, [cp(0), cp(50, "severe"), cp(100)]);
    expect(segs.map((s) => s.level)).toEqual(["low", "severe", "low"]);
    expect(segs[1].coords[0][0]).toBeCloseTo(-100 + 25 * 0.02);
    expect(segs[1].coords.at(-1)![0]).toBeCloseTo(-100 + 75 * 0.02);
    expect(segs[0].coords[0]).toEqual(r.geometry[0]);
    expect(segs[2].coords.at(-1)).toEqual(r.geometry.at(-1));
  });

  it("computes bounds over all routes", () => {
    expect(bounds([r])).toEqual([
      [-100, 40],
      [-98, 40],
    ]);
  });
});

describe("share links", () => {
  it("round-trips a trip, including commas in labels", () => {
    const trip = {
      origin: { lat: 39.7392, lon: -104.9903, label: "Denver, Colorado" },
      destination: { lat: 40.7608, lon: -111.891, label: "Salt Lake City, Utah" },
      departure: new Date("2026-12-22T15:00:00Z"),
      loadLb: 42000,
      hos: false,
    };
    const back = fromQuery(toQuery(trip))!;
    expect(back.origin).toEqual(trip.origin);
    expect(back.destination.label).toBe("Salt Lake City, Utah");
    expect(back.departure.toISOString()).toBe(trip.departure.toISOString());
    expect(back.loadLb).toBe(42000);
    expect(back.hos).toBe(false);
  });

  it("rejects malformed coordinates", () => {
    expect(fromQuery("?from=999,1,x&to=1,1,y")).toBeNull();
    expect(fromQuery("?from=abc")).toBeNull();
  });
});

describe("format", () => {
  it("formats durations, miles and weather codes", () => {
    expect(duration(45 * 60)).toBe("45 min");
    expect(duration(9 * 3600 + 6 * 60)).toBe("9h 06m");
    expect(duration(30 * 3600)).toBe("1d 6h 00m");
    expect(miles(1234.4)).toBe("1,234 mi");
    expect(weatherText(73)).toBe("Snow");
    expect(weatherText(95)).toBe("Thunderstorm");
  });
});

describe("basemap pruning", () => {
  it("drops clutter layers and keeps highways, water and labels", async () => {
    const { pruneStyle } = await import("./basemap");
    const ids = ["background", "water", "building", "poi_park", "road_minor_fill", "road_service_case", "road_mot_fill_noramp", "rail", "housenumber", "place_city_r6", "roadname_major", "roadname_minor", "boundary_state"];
    const out = pruneStyle({ version: 8, sources: {}, layers: ids.map((id) => ({ id, type: "background" })) } as never);
    expect(out.layers.map((l) => l.id)).toEqual(["background", "water", "road_mot_fill_noramp", "place_city_r6", "roadname_major", "boundary_state"]);
  });
});

describe("truck heading", () => {
  it("faces along the road (due east = 90°)", () => {
    expect(positionAt(route("A"), 1200).bearing).toBeCloseTo(90, 0);
  });
});

describe("wind field", async () => {
  const { buildWindField, sampleWind, spawn } = await import("./wind");
  it("turns 'from west' wind into eastward motion and samples bilinearly", () => {
    const h = heatmap([1, 1, 1, 1]);
    h.wind = h.wind.map(() => 20);
    h.wdir = h.wind.map(() => 270); // from the west
    const f = buildWindField(h)!;
    const s = sampleWind(f, 0.5, 0.5, 1.5, { dx: 0, dy: 0, speed: 0 })!;
    expect(s.dx).toBeCloseTo(1); // moving east (+col)
    expect(s.dy).toBeCloseTo(0);
    expect(s.speed).toBeCloseTo(20);
  });
  it("a north wind moves particles south (+row) and missing data yields no sample", () => {
    const h = heatmap([1, 1, 1, 1]);
    h.wdir = h.wind.map(() => 0);
    const f = buildWindField(h)!;
    expect(sampleWind(f, 0, 0, 0, { dx: 0, dy: 0, speed: 0 })!.dy).toBeCloseTo(1);
    expect(sampleWind(f, 9, 9, 0, { dx: 0, dy: 0, speed: 0 })).toBeNull();
  });
  it("spawns inside the corridor and returns null without directions", () => {
    const h = heatmap([1, 1, 1, 1]);
    expect(buildWindField(h)).toBeNull();
    h.wdir = h.wind.map(() => 90);
    const p = spawn(buildWindField(h)!, { col: 0, row: 0, age: 9, life: 0 }, () => 0.5);
    expect(p.age).toBe(0);
    expect(p.col).toBeGreaterThanOrEqual(-0.5);
  });
});

describe("endpoint tag placement", async () => {
  const { tagSide } = await import("./labels");
  const denver = { lat: 39.74, lon: -104.99 };
  const slc = { lat: 40.76, lon: -111.89 };
  // one road leaves Denver north then heads west; another heads straight west
  const north: [number, number][] = [[-104.99, 39.74], [-104.99, 40.5], [-108, 41.2], [-111.89, 40.76]];
  const west: [number, number][] = [[-104.99, 39.74], [-106.5, 39.6], [-110, 39.3], [-111.7, 40.2], [-111.89, 40.76]];
  it("faces away from the roads and stays inside the fitted view", () => {
    // Denver sits on the east edge, so "right" would run off the canvas: below is clear
    // (and on the east edge it extends west, back into the view)
    expect(tagSide(denver, true, [{ geometry: north }, { geometry: west }])).toEqual({ side: "below", align: "end" });
    // Salt Lake City is on the west edge (panel side, so never "left"); the
    // roads arrive from the east and the south, which leaves "above" clearest
    expect(tagSide(slc, false, [{ geometry: north }, { geometry: west }])).toEqual({ side: "above", align: "start" });
    // with only the southern road, "right" is clear again
    expect(tagSide(slc, false, [{ geometry: west }]).side).toBe("right");
  });
  it("defaults to the right before any route exists", () => {
    expect(tagSide(denver, true, []).side).toBe("right");
  });
});

describe("truck clock", async () => {
  const { playEnd, playSpeed, playStep, arrivalHour } = await import("./playback");
  const at = (s: number) => new Date(Date.parse(route("A").departure) + s * 1000).toISOString();
  // 100 mi at 60 mph (a vertex every 10 mi / 600 s) with a 30-min break at
  // mile 45: vertices after the break are reached 1,800 s later.
  const withBreak = route("A", {
    vertex_times: route("A").vertex_times.map((t) => (t > 2700 ? t + 1800 : t)),
    stops: [{ kind: "break", mile: 45, lat: 40, lon: -99.1, start: at(2700), end: at(4500), duration_s: 1800 }],
  });

  it("parks the truck for the whole stop instead of creeping along the road", () => {
    for (const s of [2700, 3000, 3600, 4200, 4500]) expect(positionAt(withBreak, s).mile).toBeCloseTo(45, 5);
    for (const s of [2700, 3600, 4499]) expect(positionAt(withBreak, s).parked).toBe(true);
    for (const s of [0, 1200, 2699, 4500, 6000, 9000]) expect(positionAt(withBreak, s).parked).toBe(false);
    expect(positionAt(withBreak, 1200).mile).toBeCloseTo(20, 5); // before: 60 mph
    expect(positionAt(withBreak, 4500 + 300).mile).toBeCloseTo(50, 5); // after: 60 mph again
    expect(positionAt(withBreak, 9000).arrived).toBe(true);
  });

  it("counts as arrived when Play stops at the arrival hour (float round-trip)", () => {
    const r = route("A", { vertex_times: route("A").vertex_times.map((t, i, a) => (i === a.length - 1 ? 32401 : t * 5)) });
    const endH = playEnd([r], 48); // 32401 / 3600 h; × 3600 gives 32400.999999999996
    expect(endH * 3600).toBeLessThan(32401);
    expect(positionAt(r, endH * 3600).arrived).toBe(true);
  });

  it("puts every truck on its checkpoints at their ETAs (recorded plan)", () => {
    const evs = recorded
      .trim()
      .split("\n")
      .map((l: string) => JSON.parse(l));
    const routes = evs.find((e: { type: string }) => e.type === "routes").routes as ReturnType<typeof route>[];
    const cps = evs.find((e: { type: string }) => e.type === "analysis").checkpoints as Record<string, { mile: number; eta: string }[]>;
    let checked = 0;
    for (const r of routes)
      for (const c of cps[r.id]) {
        const secs = (Date.parse(c.eta) - Date.parse(r.departure)) / 1000;
        expect(Math.abs(positionAt(r, secs).mile - c.mile)).toBeLessThan(1);
        checked++;
      }
    expect(checked).toBeGreaterThan(100);
  });

  it("plays until the last truck arrives, so none is left halfway", () => {
    const slow = route("B", { vertex_times: route("B").vertex_times.map((t) => t * 2) });
    expect(arrivalHour(route("A"))).toBeCloseTo(6000 / 3600);
    expect(playEnd([route("A")], 48)).toBeCloseTo(6000 / 3600); // arrival, in hours after departure
    expect(playEnd([route("A"), slow, withBreak], 48)).toBeCloseTo(12000 / 3600); // the slowest truck
    expect(playEnd([withBreak, route("A")], 48)).toBeCloseTo(7800 / 3600); // HOS stops count
    expect(playEnd([route("A", { vertex_times: [0, 60 * 3600] })], 48)).toBe(48); // capped to the forecast
    expect(playEnd([], 48)).toBe(48);
    // at the end every truck is at its destination
    const end = playEnd([route("A"), slow, withBreak], 48) * 3600;
    for (const r of [route("A"), slow, withBreak]) expect(positionAt(r, end).arrived).toBe(true);
  });

  it("steps playback frame by frame and stops exactly at the end", () => {
    const end = 9;
    const speed = playSpeed(end); // 0.75 h a second
    expect(playStep(0, 1 / 60, end)).toEqual({ hour: speed / 60, done: false });
    expect(playStep(3, 5, end).hour).toBeCloseTo(3 + 0.25 * speed); // background tab: capped jump
    expect(playStep(3, -1, end).hour).toBe(3); // clock skew never runs backwards
    expect(playStep(8.99, 0.1, end)).toEqual({ hour: 9, done: true }); // lands on the end, not past it
    expect(playStep(9, 0.016, end)).toEqual({ hour: 9, done: true });
    expect(playStep(30, 0.016, end)).toEqual({ hour: 30, done: true }); // dragged past the end: no jump back
    // a whole run at 60 fps takes about PLAY_SECONDS and reaches the end
    let h = 0;
    let frames = 0;
    for (let done = false; !done; frames++) ({ hour: h, done } = playStep(h, 1 / 60, end));
    expect(h).toBe(9);
    expect(frames / 60).toBeCloseTo(12, 0);
  });

  it("plays at a watchable pace", () => {
    expect(playSpeed(9)).toBeCloseTo(0.75); // a 9-hour trip plays in 12 s
    expect(playSpeed(1)).toBe(0.5); // short trips: never slower than 30 min a second
    expect(playSpeed(100)).toBe(4);
  });
});

describe("timeline ruler", async () => {
  const { rulerTicks, viewSpan, tickStep } = await import("./timeline");
  // local times, so the checks hold in any time zone
  const tue7pm = new Date(2026, 11, 22, 19, 0); // Tue 22 Dec 2026, 7 PM
  const at = (start: Date, h: number) => new Date(start.getTime() + h * 3_600_000);

  it("spans the trip or the whole forecast window", () => {
    expect(viewSpan("full", 10.25, 48)).toBe(48);
    expect(viewSpan("trip", 10.25, 48)).toBe(12); // last arrival plus a little room, whole hours
    expect(viewSpan("trip", 1, 48)).toBe(2); // never narrower than 2 h
    expect(viewSpan("trip", 47, 48)).toBe(48); // never past the forecast
    expect([4, 8, 12, 16, 24, 30, 48].map(tickStep)).toEqual([1, 1, 2, 2, 3, 3, 6]);
  });

  it("names local midnights for their day, not the departure time + 24 h", () => {
    const ticks = rulerTicks(tue7pm, 48);
    const majors = ticks.filter((t) => t.kind === "major");
    expect(majors.map((t) => [t.h, t.label])).toEqual([
      [5, "Wed"],
      [29, "Thu"],
    ]);
    for (const t of majors) expect(at(tue7pm, t.h).getHours()).toBe(0);
    for (const t of ticks.filter((x) => x.kind === "minor")) expect(at(tue7pm, t.h).getHours() % 6).toBe(0);
    expect(ticks.find((t) => t.h === 11)?.label).toBe("6 AM");
    // ascending, inside the ruler
    expect(ticks.map((t) => t.h)).toEqual([...ticks.map((t) => t.h)].sort((a, b) => a - b));
    expect(Math.max(...ticks.map((t) => t.h))).toBeLessThanOrEqual(48);
  });

  it("labels the departure, dropping whichever label would collide with it", () => {
    const trip = rulerTicks(tue7pm, 12); // zoomed to a 10-hour trip: a tick every 2 h
    expect(trip[0]).toEqual({ h: 0, label: "Tue 7 PM", kind: "lead" });
    expect(trip.find((t) => t.h === 1)?.label).toBe(""); // 8 PM: too close to the departure
    expect(trip.find((t) => t.h === 5)).toEqual({ h: 5, label: "Wed", kind: "major" });
    expect(trip.find((t) => t.h === 7)?.label).toBe("2 AM");
    // a midnight right after departure wins over the departure label
    const late = rulerTicks(new Date(2026, 11, 22, 23, 0), 48);
    expect(late[0].label).toBe("");
    expect(late[1]).toEqual({ h: 1, label: "Wed", kind: "major" });
    // minutes are kept when the departure isn't on the hour
    expect(rulerTicks(new Date(2026, 11, 22, 19, 30), 12)[0].label).toBe("Tue 7:30 PM");
  });
});

describe("QA round", async () => {
  const { rulerTicks, labelWidth } = await import("./timeline");
  const { fieldMessage } = await import("./api");
  const { clockSpan } = await import("./format");

  it("never lets ruler labels overlap or run off the end, at any width", () => {
    for (const start of [new Date(2026, 11, 22, 4, 0), new Date(2026, 11, 22, 16, 30), new Date(2026, 11, 22, 23, 15)])
      for (const span of [2, 11, 24, 48])
        for (const width of [180, 250, 445, 600, 900]) {
          const boxes = rulerTicks(start, span, width)
            .filter((t) => t.label)
            .map((t) => {
              const x = (t.h / span) * width;
              const w = labelWidth(t.label);
              return t.kind === "lead" ? [x - 2, x - 2 + w] : [x - w / 2, x + w / 2];
            })
            .sort((a, b) => a[0] - b[0]);
          for (let i = 1; i < boxes.length; i++) expect(boxes[i][0]).toBeGreaterThanOrEqual(boxes[i - 1][1] + 8 - 1e-9);
          for (const b of boxes) expect(b[1]).toBeLessThanOrEqual(width + 6);
        }
    // a phone-width trip ruler still shows hours, not just the departure
    expect(rulerTicks(new Date(2026, 11, 22, 4, 0), 11, 250).filter((t) => t.kind === "minor" && t.label).length).toBeGreaterThan(0);
  });

  it("phrases server field errors for people", () => {
    expect(fieldMessage({ non_field_errors: ["Origin and destination are the same place."] })).toBe("Origin and destination are the same place.");
    expect(fieldMessage({ departure: ["Forecasts are reliable only up to 7 days ahead."] })).toBe("Departure: Forecasts are reliable only up to 7 days ahead.");
    expect(fieldMessage({ departure: ["Departure must be now or in the future."] })).toBe("Departure must be now or in the future.");
    expect(fieldMessage({ load_weight_lb: ["Ensure this value is less than or equal to 200000."] })).toMatch(/^Load: /);
  });

  it("names the day on both ends of a span that crosses midnight", () => {
    const a = new Date(2026, 11, 22, 23, 30);
    expect(clockSpan(a, new Date(2026, 11, 22, 23, 50))).toBe("Tue 11:30 PM–11:50 PM");
    expect(clockSpan(a, new Date(2026, 11, 23, 0, 40))).toBe("Tue 11:30 PM–Wed 12:40 AM");
  });
});

describe("rain and snow layers", async () => {
  const { RAMPS, rampColor } = await import("./palette");
  const { TRACE, layerHours, layerPresence } = await import("./heatmap");

  it("draws any measurable rain or snow as a clearly visible wash", () => {
    // drizzle and flurries: at least ~35% alpha before the map's 0.85 layer opacity
    expect(rampColor(RAMPS.rain.stops, 0.005)[3]).toBeGreaterThanOrEqual(90);
    expect(rampColor(RAMPS.snow.stops, 0.02)[3]).toBeGreaterThanOrEqual(90);
    expect(rampColor(RAMPS.rain.stops, 0)[3]).toBe(0); // dry stays clear
    expect(rampColor(RAMPS.snow.stops, 0)[3]).toBe(0);
    // stronger never fades
    for (const layer of ["rain", "snow"] as const) {
      let prev = 0;
      for (const v of [0.005, 0.01, 0.05, 0.1, 0.25, 0.5, 1, 2, 3]) {
        const a = rampColor(RAMPS[layer].stops, v)[3];
        expect(a).toBeGreaterThanOrEqual(prev);
        prev = a;
      }
    }
  });

  it("knows when a layer is empty or just specks, and when it covers most", () => {
    // 2 nodes × 4 hours of snow: nothing at hour 1, heaviest at hour 3
    const h = { hours: 4, nodes: [[0, 0], [0, 1]], snow: [0.1, 0, 0.3, 0.5, 0, 0, 0.2, 0.9], rain: [0, 0, 0, 0, 0.001, 0, 0, 0] } as never;
    const snow = layerHours(h, "snow");
    expect(Array.from(snow.max).map((v) => +v.toFixed(2))).toEqual([0.1, 0, 0.3, 0.9]);
    expect(Array.from(snow.wet)).toEqual([1, 0, 2, 2]);
    expect(layerPresence(snow, "snow", 1)).toMatchObject({ state: "none", peak: { hour: 3 } }); // most coverage; a tie goes to the heavier hour
    expect(layerPresence(snow, "snow", 1.5)?.state).not.toBe("none"); // blending into hour 2's snow
    expect(layerPresence(layerHours(h, "rain"), "rain", 2)).toMatchObject({ state: "none", peak: null }); // below a trace all window
    expect(layerPresence(snow, "wind", 0)).toBeNull(); // wind and risk always draw
    expect(TRACE.rain).toBeLessThan(0.1); // well under the Moderate band
  });

  it("calls a few specks scattered (Denver, NC: 2 wet points of 192 at T+0)", () => {
    const N = 192;
    const H = 20;
    const rain = new Array(N * H).fill(0);
    for (let n = 0; n < 2; n++) rain[n * H + 0] = 0.04; // T+0: two specks
    for (let n = 0; n < 38; n++) rain[n * H + 15] = 0.3; // T+15: a fifth of the corridor
    const stats = layerHours({ hours: H, nodes: Array.from({ length: N }, (_, i) => [0, i]), rain } as never, "rain");
    expect(layerPresence(stats, "rain", 0)).toMatchObject({ state: "scattered", wet: 2, peak: { hour: 15 } });
    expect(layerPresence(stats, "rain", 15)?.state).toBe("shown");
  });

});
