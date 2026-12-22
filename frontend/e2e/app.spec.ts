import { expect, test, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const fixture = readFileSync(fileURLToPath(new URL("./fixtures/plan.ndjson", import.meta.url)), "utf8");
const events = fixture
  .trim()
  .split("\n")
  .map((l) => JSON.parse(l));
const routesEv = events.find((e) => e.type === "routes");
const analysisEv = events.find((e) => e.type === "analysis");
const recommended = analysisEv.intervals["25"].recommendation.recommended_id as string;
const heatEv = events.find((e) => e.type === "heatmap");
const lastArrivalH = Math.max(...routesEv.routes.map((r: { vertex_times: number[] }) => r.vertex_times[r.vertex_times.length - 1] / 3600));

async function mockApi(page: Page, opts: { plan?: string; status?: number } = {}) {
  await page.route(/\/api\/health/, (r) => r.fulfill({ json: { status: "ok", routing_provider: "tomtom" } }));
  await page.route(/\/api\/geocode/, (r) =>
    r.fulfill({
      json: {
        results: [
          { label: "Denver, CO", lat: 39.7392, lon: -104.9903 },
          { label: "Salt Lake City, UT", lat: 40.7608, lon: -111.891 },
        ],
      },
    }),
  );
  await page.route(/\/api\/plan/, (r) =>
    r.fulfill({ status: opts.status ?? 200, contentType: "application/x-ndjson", body: opts.plan ?? fixture }),
  );
}

function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  page.on("console", (m) => {
    if (m.type() === "error" && !/WebGL|GPU stall|swiftshader/i.test(m.text())) errors.push(`console: ${m.text()}`);
  });
  return errors;
}

async function planDemo(page: Page) {
  await page.getByRole("button", { name: "Denver → Salt Lake City" }).click();
  await page.getByRole("button", { name: /find safest route/i }).click();
  await expect(page.getByTestId("timings")).toBeVisible({ timeout: 15_000 });
}

test.beforeEach(async ({ page }) => {
  await mockApi(page);
});

test("plans a trip end-to-end with no console errors", async ({ page }) => {
  const errors = collectErrors(page);
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Weather-Aware Truck Routing" })).toBeVisible();
  await planDemo(page);

  // recommendation + three ranked cards, recommended first
  await expect(page.getByRole("status").filter({ hasText: "Recommended ·" })).toContainText(`Route ${recommended}`);
  const cards = page.getByRole("list", { name: "Route options" }).getByRole("listitem");
  await expect(cards).toHaveCount(routesEv.routes.length);
  await expect(cards.first()).toContainText("Recommended");

  // the map really drew the routes and checkpoints
  await page.waitForFunction(() => !!(window as unknown as { __map?: { getLayer(id: string): unknown } }).__map?.getLayer("heat"));
  const drawn = await page.evaluate(async () => {
    type Src = { getData(): Promise<{ features: unknown[] }> };
    const m = (window as unknown as { __map: { getSource(s: string): Src; getLayer(id: string): unknown } }).__map;
    const data = await m.getSource("routes").getData();
    return { segments: data.features.length, heat: !!m.getLayer("heat") };
  });
  expect(drawn.segments).toBeGreaterThan(10);
  expect(drawn.heat).toBe(true);

  // wind streaks animate over the corridor (the recording carries directions)
  await expect(page.locator(".wind-canvas")).toHaveCount(1);
  const inked = await page.waitForFunction(() => {
    const c = document.querySelector<HTMLCanvasElement>(".wind-canvas");
    const d = c?.getContext("2d")?.getImageData(0, 0, c.width, c.height).data;
    let n = 0;
    for (let i = 3; d && i < d.length; i += 4) if (d[i] > 0) n++;
    return n > 200;
  });
  expect(await inked.jsonValue()).toBe(true);

  // share link encodes the trip
  expect(page.url()).toContain("from=");
  expect(errors).toEqual([]);
});

test("autocomplete with keyboard", async ({ page }) => {
  await page.goto("/");
  const origin = page.getByRole("combobox", { name: /origin/i });
  await origin.fill("Denv");
  await expect(page.getByRole("listbox")).toBeVisible();
  await origin.press("Enter");
  await expect(origin).toHaveValue("Denver, CO");
});

test("interval toggle, route selection, checkpoint hover popup", async ({ page, isMobile }) => {
  await page.goto("/");
  await planDemo(page);
  for (const iv of ["10 mi", "50 mi", "25 mi"]) {
    await page.getByRole("button", { name: iv, exact: true }).click();
    await expect(page.getByRole("button", { name: iv, exact: true })).toHaveAttribute("aria-pressed", "true");
  }
  const second = page.getByRole("list", { name: "Route options" }).getByRole("listitem").nth(1).getByRole("button");
  await second.click();
  await expect(second).toHaveAttribute("aria-pressed", "true");
  const table = page.getByRole("table", { name: /checkpoints/i });
  await expect(table).toBeVisible();
  if (!isMobile) {
    await table.getByRole("row").nth(3).hover();
    await expect(page.locator(".cp-popup")).toContainText("ETA");
  }
});

test("forecast scrubber: slider, play/pause, layers", async ({ page }) => {
  test.slow(); // waits for real-time playback twice
  await page.goto("/");
  await planDemo(page);
  const slider = page.getByRole("slider", { name: /forecast hour/i });
  await page.getByRole("button", { name: "48 h", exact: true }).click(); // the whole forecast window
  await slider.fill("24");
  await expect(page.getByText(/T\+24 h/)).toBeVisible();
  for (const l of ["Wind", "Rain", "Snow", "Risk"]) {
    await page.getByRole("button", { name: l, exact: true }).click();
    await expect(page.getByRole("button", { name: l, exact: true })).toHaveAttribute("aria-pressed", "true");
  }

  // Play drives every truck and stops by itself when the last one arrives:
  // clock, slider, playhead and trucks end together, none left halfway.
  const lastH = lastArrivalH;
  await slider.fill(String(Math.floor(lastH * 4) / 4 - 0.5));
  await page.getByRole("button", { name: /play forecast/i }).click();
  await expect(page.getByRole("button", { name: /play forecast/i })).toBeVisible({ timeout: 10_000 });
  expect(Math.abs(Number(await slider.inputValue()) - lastH)).toBeLessThanOrEqual(0.25);
  await expect(page.locator(".truck-marker.is-arrived")).toHaveCount(routesEv.routes.length);
  await expect(page.locator(".truck-marker.is-selected .t-callout")).toContainText("Arrived");
  const playhead = page.locator(".timeline.is-running .playhead");
  await expect(playhead).toBeVisible();

  // the trip is over, so Play drives it again from departure, and the
  // playhead on the ruler moves with it
  const headX = async () => (await playhead.boundingBox())!.x;
  const endX = await headX();
  await page.getByRole("button", { name: /play forecast/i }).click();
  await expect.poll(async () => Number(await slider.inputValue())).toBeLessThan(lastH / 2);
  const x1 = await headX();
  await expect.poll(headX).toBeGreaterThan(x1);
  await page.getByRole("button", { name: /pause forecast/i }).click();
  const v = Number(await slider.inputValue());
  expect(v).toBeGreaterThan(0);
  expect(v).toBeLessThan(lastH); // paused mid-trip
  expect(await headX()).toBeLessThan(endX);
});

test("timeline zooms to the trip or to the 48-hour forecast", async ({ page }) => {
  await page.goto("/");
  await planDemo(page);
  const slider = page.getByRole("slider", { name: /forecast hour/i });
  const trip = page.getByRole("button", { name: "Trip", exact: true });
  const full = page.getByRole("button", { name: "48 h", exact: true });
  const maxH = heatEv.hours - 1;
  const tripSpan = Math.min(maxH, Math.max(2, Math.ceil(lastArrivalH + Math.max(0.75, lastArrivalH * 0.08))));

  // the trip view is the default: the ruler runs from departure to just past the last arrival
  await expect(trip).toHaveAttribute("aria-pressed", "true");
  await expect(slider).toHaveAttribute("max", String(tripSpan));
  await expect(page.locator(".tick.lead em")).toHaveText(/^(Sun|Mon|Tue|Wed|Thu|Fri|Sat) \d{1,2}(:\d{2})? (AM|PM)$/);
  // day names sit on local midnights
  await full.click();
  await expect(slider).toHaveAttribute("max", String(maxH));
  const majors = page.locator(".tick.major em");
  expect(await majors.count()).toBeGreaterThanOrEqual(1);
  await expect(majors.first()).toHaveText(/^(Sun|Mon|Tue|Wed|Thu|Fri|Sat)$/);

  // past the trip in the 48 h view, then back: the clock is kept on the ruler
  await slider.fill("30");
  await expect(page.getByText(/T\+30 h/)).toBeVisible();
  await trip.click();
  await expect(trip).toHaveAttribute("aria-pressed", "true");
  expect(Number(await slider.inputValue())).toBe(tripSpan);
  // and the playhead sits at the right end
  const track = (await page.locator(".playhead-track").boundingBox())!;
  const head = (await page.locator(".playhead").boundingBox())!;
  expect(Math.abs(head.x + head.width / 2 - (track.x + track.width))).toBeLessThan(3);
});

test("the slider takes clicks everywhere, night-shaded hours included", async ({ page }) => {
  await page.goto("/");
  await planDemo(page);
  const slider = page.getByRole("slider", { name: /forecast hour/i });
  await page.getByRole("button", { name: "48 h", exact: true }).click();
  await slider.scrollIntoViewIfNeeded();
  const box = (await slider.boundingBox())!;
  // every point along the track, whether or not a night band is drawn above it
  for (const f of [0.15, 0.4, 0.75]) {
    const x = box.x + box.width * f;
    const y = box.y + box.height / 2;
    expect(await page.evaluate(([px, py]) => document.elementFromPoint(px, py)?.tagName, [x, y])).toBe("INPUT");
    await page.mouse.click(x, y);
    await expect.poll(async () => Number(await slider.inputValue())).toBeGreaterThan(48 * f - 3);
  }
});

test("map zoom buttons stay above the timeline dock and work", async ({ page, isMobile }) => {
  if (!isMobile) await page.setViewportSize({ width: 1024, height: 768 }); // the dock reaches the right edge here
  await page.goto("/");
  await planDemo(page);
  const zoomIn = page.getByRole("button", { name: "Zoom in" });
  await zoomIn.scrollIntoViewIfNeeded();
  const b = (await zoomIn.boundingBox())!;
  const hit = await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest(".maplibregl-ctrl") != null, [b.x + b.width / 2, b.y + b.height / 2]);
  expect(hit).toBe(true); // not under the dock
  const z0 = await page.evaluate(() => (window as unknown as { __map: { getZoom(): number } }).__map.getZoom());
  await zoomIn.click();
  await expect.poll(() => page.evaluate(() => (window as unknown as { __map: { getZoom(): number } }).__map.getZoom())).toBeGreaterThan(z0 + 0.5);
});

test("rain and snow say when there is nothing, or only specks, to draw, and jump to the most", async ({ page }) => {
  // the recording: no rain in 48 h; snow on 4 of 173 corridor points at T+0,
  // none at T+2, and the most (23 points) at T+9
  await page.goto("/");
  await planDemo(page);
  const note = page.locator(".layer-note");
  const slider = page.getByRole("slider", { name: /forecast hour/i });
  await page.getByRole("button", { name: "Rain", exact: true }).click();
  await expect(note).toContainText("No rain is forecast along the route in the next 48 hours");
  await page.getByRole("button", { name: "Snow", exact: true }).click();
  await expect(note).toContainText("Only scattered snow at this hour (4 small patches");
  await expect(note).toContainText(/Most snow: .* \(T\+9 h\)/);
  await slider.fill("2");
  await expect(note).toContainText("No snow along the route at this hour.");
  await note.getByRole("button", { name: "Show it" }).click();
  await expect(note).toHaveCount(0); // T+9: snow over a good part of the corridor, drawn on the map
  expect(Number(await slider.inputValue())).toBe(9);
  await page.getByRole("button", { name: "Off", exact: true }).click();
  await expect(note).toHaveCount(0); // no note with the heatmap off
});

test("Play after flying to a checkpoint brings the trucks back on screen", async ({ page, isMobile }) => {
  test.skip(!!isMobile, "the table row click is a desktop flow here");
  await page.goto("/");
  await planDemo(page);
  const table = page.getByRole("table", { name: /checkpoints/i });
  await table.getByRole("row").nth(6).click(); // the map flies in to zoom 7.5 on that checkpoint
  await page.waitForFunction(() => {
    const m = (window as unknown as { __map: { getZoom(): number; isMoving(): boolean } }).__map;
    return m.getZoom() >= 7.4 && !m.isMoving();
  });
  await page.getByRole("button", { name: /play forecast/i }).click();
  await page.waitForTimeout(1500);
  const inView = await page.evaluate(() => {
    const el = document.querySelector<HTMLElement>(".truck-marker.is-selected")!;
    const r = el.getBoundingClientRect();
    const m = document.querySelector(".maplibregl-map")!.getBoundingClientRect();
    return r.left >= m.left && r.right <= m.right && r.top >= m.top && r.bottom <= m.bottom;
  });
  expect(inView).toBe(true);
});

test("Back to results discards edits that weren't planned", async ({ page }) => {
  await page.goto("/");
  await planDemo(page);
  const ticket = page.getByRole("region", { name: "Trip" });
  const before = (await ticket.textContent())!;
  await page.getByRole("button", { name: "Edit trip" }).click();
  await page.getByRole("button", { name: "Empty", exact: true }).click();
  await page.getByRole("button", { name: "Swap origin and destination" }).click();
  await page.getByRole("button", { name: "Back to results" }).click();
  await expect(ticket).toHaveText(before); // the ticket still describes the planned trip
  await expect(ticket).toBeFocused(); // focus lands on what replaced the form, not <body>
  await page.getByRole("button", { name: "Edit trip" }).click();
  await expect(page.getByRole("combobox").first()).toHaveValue(/Denver/); // and the form holds it too
});

test("trucks at an HOS stop are marked parked, not stuck", async ({ page }) => {
  await page.goto("/");
  await planDemo(page);
  type Stop = { start: string; end: string };
  const r = routesEv.routes.find((x: { stops: Stop[] }) => x.stops.length);
  test.skip(!r, "the recorded plan has no HOS stop");
  const s: Stop = r.stops[0];
  const dep = Date.parse(r.departure);
  const h = Math.ceil(((Date.parse(s.start) - dep) / 3_600_000) * 4) / 4; // a slider step inside the stop
  expect(h).toBeLessThan((Date.parse(s.end) - dep) / 3_600_000);
  await page.getByRole("slider", { name: /forecast hour/i }).fill(String(h));
  const truck = page.locator(".truck-marker").filter({ has: page.locator(`b:text-is("${r.id}")`) });
  await expect(truck).toHaveClass(/is-parked/);
  await expect(truck).not.toHaveClass(/is-arrived/);
});

test("shared link restores and auto-plans the trip", async ({ page }) => {
  const q =
    "?from=39.73920%2C-104.99030%2CDenver%2C+Colorado&to=40.76080%2C-111.89100%2CSalt+Lake+City%2C+Utah&load=30000";
  await page.goto("/" + q);
  await expect(page.getByTestId("timings")).toBeVisible({ timeout: 15_000 });
  const ticket = page.getByRole("region", { name: "Trip" });
  await expect(ticket).toContainText("Salt Lake City");
  await expect(ticket).toContainText("30,000 lb");
});

test("the form folds into a trip ticket and unfolds to edit", async ({ page }) => {
  await page.goto("/");
  await planDemo(page);
  const ticket = page.getByRole("region", { name: "Trip" });
  await expect(ticket).toContainText("Denver");
  await expect(ticket).toContainText("Salt Lake City");
  await expect(page.getByRole("form", { name: "Trip details" })).toHaveCount(0);

  await ticket.getByRole("button", { name: "Edit trip" }).click();
  await expect(page.getByRole("combobox", { name: /destination/i })).toHaveValue("Salt Lake City, Utah");
  // results stay visible underneath while editing
  await expect(page.getByRole("list", { name: "Route options" })).toBeVisible();
  await page.getByRole("button", { name: "Back to results" }).click();
  await expect(page.getByRole("region", { name: "Trip" })).toBeVisible();
  await expect(page.getByRole("form", { name: "Trip details" })).toHaveCount(0);
});

test("server validation error is shown, not swallowed", async ({ page }) => {
  await page.unroute(/\/api\/plan/);
  await page.route(/\/api\/plan/, (r) =>
    r.fulfill({ status: 400, json: { error: "invalid_request", fields: { departure: ["Forecasts are reliable only up to 7 days ahead."] } } }),
  );
  await page.goto("/");
  await page.getByRole("button", { name: "Denver → Salt Lake City" }).click();
  await page.getByRole("button", { name: /find safest route/i }).click();
  await expect(page.getByRole("alert")).toContainText("7 days");
});

test("mid-stream failure keeps routes and explains the error", async ({ page }) => {
  await page.unroute(/\/api\/plan/);
  const partial = [JSON.stringify(routesEv), JSON.stringify({ type: "error", code: "weather_unavailable", message: "Weather service is busy" })].join("\n");
  await page.route(/\/api\/plan/, (r) => r.fulfill({ status: 200, contentType: "application/x-ndjson", body: partial }));
  await page.goto("/");
  await page.getByRole("button", { name: "Denver → Salt Lake City" }).click();
  await page.getByRole("button", { name: /find safest route/i }).click();
  await expect(page.getByRole("alert")).toContainText("Weather service is busy");
  await expect(page.getByRole("list", { name: "Route options" }).getByRole("listitem")).toHaveCount(routesEv.routes.length);
});


test("responsive layout: floating panel on desktop, map-first stack on phones", async ({ page, isMobile }) => {
  await page.goto("/");
  const map = await page.getByTestId("map").boundingBox();
  const panel = await page.getByRole("complementary", { name: "Trip planner" }).boundingBox();
  const vw = page.viewportSize()!.width;
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(vw); // no sideways scroll
  if (isMobile) {
    expect(map!.y).toBeLessThan(panel!.y); // map on top
    expect(panel!.width).toBeGreaterThan(vw - 2);
  } else {
    expect(map!.width).toBeGreaterThanOrEqual(vw - 2); // full-bleed map
    expect(panel!.x).toBeGreaterThan(0); // floating card
  }
});
