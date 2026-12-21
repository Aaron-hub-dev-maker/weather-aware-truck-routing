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
  await expect(page.getByRole("status").filter({ hasText: "Recommendation" })).toContainText(`Route ${recommended}`);
  const cards = page.getByRole("list", { name: "Route options" }).getByRole("listitem");
  await expect(cards).toHaveCount(routesEv.routes.length);
  await expect(cards.first()).toContainText("Recommended");

  // the map really drew the routes and checkpoints
  const drawn = await page.evaluate(() => {
    const m = (window as unknown as { __map: { querySourceFeatures(s: string): unknown[]; getLayer(id: string): unknown } }).__map;
    return { segments: m.querySourceFeatures("routes").length, heat: !!m.getLayer("heat") };
  });
  expect(drawn.segments).toBeGreaterThan(10);
  expect(drawn.heat).toBe(true);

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
    await page.getByRole("radio", { name: iv }).click();
    await expect(page.getByRole("radio", { name: iv })).toHaveAttribute("aria-checked", "true");
  }
  const second = page.getByRole("list", { name: "Route options" }).getByRole("listitem").nth(1);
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
  await page.goto("/");
  await planDemo(page);
  const slider = page.getByRole("slider", { name: /forecast hour/i });
  await slider.fill("24");
  await expect(page.getByText(/T\+24 h/)).toBeVisible();
  for (const l of ["Wind", "Rain", "Snow", "Risk"]) {
    await page.getByRole("radio", { name: l }).click();
    await expect(page.getByRole("radio", { name: l })).toHaveAttribute("aria-checked", "true");
  }
  await page.getByRole("button", { name: /play forecast/i }).click();
  await page.waitForTimeout(600);
  await page.getByRole("button", { name: /pause forecast/i }).click();
  const v = Number(await slider.inputValue());
  expect(v).toBeGreaterThan(24);
});

test("heatmap animation stays smooth (frame budget)", async ({ page, isMobile }) => {
  test.skip(isMobile, "measured on desktop");
  await page.goto("/");
  await planDemo(page);
  // Drive the slider programmatically for 2 s and measure frame intervals.
  const stats = await page.evaluate(async () => {
    const input = document.querySelector<HTMLInputElement>('input[aria-label="Forecast hour after departure"]')!;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    const gaps: number[] = [];
    let last = performance.now();
    const start = last;
    let h = 0;
    await new Promise<void>((done) => {
      const tick = (t: number) => {
        gaps.push(t - last);
        last = t;
        h = (h + 0.25) % 48;
        setter.call(input, String(h));
        input.dispatchEvent(new Event("input", { bubbles: true }));
        if (t - start < 2000) requestAnimationFrame(tick);
        else done();
      };
      requestAnimationFrame(tick);
    });
    gaps.sort((a, b) => a - b);
    return { frames: gaps.length, p95: gaps[Math.floor(gaps.length * 0.95)] };
  });
  console.log("scrub frames", stats);
  expect(stats.frames).toBeGreaterThan(40); // software-GL CI machines are slow; real GPUs hit ~60 fps
  expect(stats.p95).toBeLessThan(120);
});

test("shared link restores and auto-plans the trip", async ({ page }) => {
  const q =
    "?from=39.73920%2C-104.99030%2CDenver%2C+Colorado&to=40.76080%2C-111.89100%2CSalt+Lake+City%2C+Utah&load=30000";
  await page.goto("/" + q);
  await expect(page.getByTestId("timings")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole("combobox", { name: /destination/i })).toHaveValue("Salt Lake City, Utah");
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
