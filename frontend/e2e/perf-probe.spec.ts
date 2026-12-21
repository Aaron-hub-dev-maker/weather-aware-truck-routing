// Ad-hoc performance probe (not part of the suite): `npx playwright test e2e/perf.probe.ts --project=desktop`
import { test } from "@playwright/test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const fixture = readFileSync(fileURLToPath(new URL("./fixtures/plan.ndjson", import.meta.url)), "utf8");

test.skip(!process.env.PERF_PROBE, "manual probe");

for (const hide of [[], ["route-glow"], ["heat"], ["route-glow", "heat", "route-alt", "route-casing", "route-line", "cp-circle"]]) test(`probe hide=${hide.join("+") || "none"}`, async ({ page }) => {
  await page.route(/\/api\/health/, (r) => r.fulfill({ json: { status: "ok", routing_provider: "tomtom" } }));
  await page.route(/\/api\/plan/, (r) => r.fulfill({ status: 200, contentType: "application/x-ndjson", body: fixture }));
  await page.goto("/");
  await page.getByRole("button", { name: "Denver → Salt Lake City" }).click();
  await page.getByRole("button", { name: /find safest route/i }).click();
  await page.getByTestId("timings").waitFor();
  await page.waitForTimeout(1500);
  await page.evaluate((h) => ((window as any).__hide = h), hide);
  const out = await page.evaluate(async () => {
    const gl = document.createElement("canvas").getContext("webgl2")!;
    const ext = gl.getExtension("WEBGL_debug_renderer_info");
    const renderer = ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : "unknown";
    const m = (window as any).__map;
    for (const id of (window as any).__hide ?? []) m.setLayoutProperty(id, "visibility", "none");
    const renders: number[] = [];
    let r0 = 0;
    m.on("render", () => {
      const t = performance.now();
      if (r0) renders.push(t - r0);
      r0 = t;
    });
    const input = document.querySelector<HTMLInputElement>('input[aria-label="Forecast hour after departure"]')!;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    const sync: number[] = [];
    const gaps: number[] = [];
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
        sync.push(performance.now() - w0);
        if (t - start < 3000) requestAnimationFrame(tick);
        else done();
      };
      requestAnimationFrame(tick);
    });
    const q = (a: number[], p: number) => [...a].sort((x, y) => x - y)[Math.floor(a.length * p)]?.toFixed(1);
    return { renderer, frames: gaps.length, gap_p50: q(gaps, 0.5), gap_p95: q(gaps, 0.95), sync_p50: q(sync, 0.5), sync_p95: q(sync, 0.95), mapRenders: renders.length };
  });
  console.log(hide.join("+") || "none", JSON.stringify(out));
});
