import { expect, test, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// Runs in its own Playwright project *after* the functional suites, on one
// worker, so the timing isn't distorted by other browsers competing for CPU.
const fixture = readFileSync(fileURLToPath(new URL("./fixtures/plan.ndjson", import.meta.url)), "utf8");

async function planDemo(page: Page) {
  await page.route(/\/api\/health/, (r) => r.fulfill({ json: { status: "ok", routing_provider: "tomtom" } }));
  await page.route(/\/api\/plan/, (r) => r.fulfill({ status: 200, contentType: "application/x-ndjson", body: fixture }));
  await page.getByRole("button", { name: "Denver → Salt Lake City" }).click();
  await page.getByRole("button", { name: /find safest route/i }).click();
  await expect(page.getByTestId("timings")).toBeVisible({ timeout: 15_000 });
}

test("heatmap scrubbing stays within the frame budget", async ({ page }) => {
  await page.goto("/");
  await planDemo(page);
  // steady state: camera flight finished, tiles loaded
  await page.waitForFunction(() => {
    const m = (window as unknown as { __map?: { loaded(): boolean; isMoving(): boolean; getLayer(id: string): unknown } }).__map;
    return !!m && m.loaded() && !m.isMoving() && !!m.getLayer("heat"); // map chunk is lazy-loaded
  });
  await page.waitForTimeout(800);
  // Drive the slider every animation frame for 2 s. Measure (a) the app's own
  // synchronous work per tick — what this code controls — and (b) frame cadence.
  const stats = await page.evaluate(async () => {
    const input = document.querySelector<HTMLInputElement>('input[aria-label="Forecast hour after departure"]')!;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    const gaps: number[] = [];
    const work: number[] = [];
    let last = performance.now();
    const start = last;
    let h = 0;
    await new Promise<void>((done) => {
      const tick = (t: number) => {
        gaps.push(t - last);
        last = t;
        h = (h + 0.25) % 48;
        const w0 = performance.now();
        setter.call(input, String(h));
        input.dispatchEvent(new Event("input", { bubbles: true }));
        work.push(performance.now() - w0);
        if (t - start < 2000) requestAnimationFrame(tick);
        else done();
      };
      requestAnimationFrame(tick);
    });
    const q = (a: number[], p: number) => [...a].sort((x, y) => x - y)[Math.floor(a.length * p)];
    return { frames: gaps.length, gapP50: q(gaps, 0.5), workP50: q(work, 0.5), workP95: q(work, 0.95) };
  });
  console.log("scrub", stats);
  // app JS per tick: typically a few ms, and even the slow tail fits one 60 fps frame
  expect(stats.workP50).toBeLessThan(8);
  expect(stats.workP95).toBeLessThan(16.7);
  if (!process.env.CI) expect(stats.gapP50).toBeLessThan(45); // CI uses software GL
});
