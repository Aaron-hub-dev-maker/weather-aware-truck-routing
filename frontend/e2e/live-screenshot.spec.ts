// Manual: captures README screenshots from the *live* deployment with real data.
//   LIVE_SHOTS=1 npx playwright test e2e/live-screenshot.spec.ts --project=desktop
import { test, expect } from "@playwright/test";

const LIVE = "https://weather-aware-truck-routing-orpin.vercel.app";
const TRIP = "?from=47.60323%2C-122.33028%2CSeattle%2C+WA&to=43.61579%2C-116.20158%2CBoise%2C+ID&load=42000";

test.skip(!process.env.LIVE_SHOTS, "manual");
test.use({ viewport: { width: 1600, height: 900 }, deviceScaleFactor: 1.5 });

test("live screenshot", async ({ page }) => {
  test.setTimeout(180_000);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.goto(LIVE + TRIP);
  await expect(page.getByTestId("timings")).toBeVisible({ timeout: 120_000 });
  await page.waitForFunction(() => {
    const m = (window as unknown as { __map?: { loaded(): boolean; isMoving(): boolean } }).__map;
    return !!m && m.loaded() && !m.isMoving();
  });
  await page.getByRole("slider", { name: /forecast hour/i }).fill("5");
  await page.getByRole("slider", { name: /forecast hour/i }).blur();
  await page.waitForTimeout(2500);
  await page.screenshot({ path: "../docs/screenshot.png" });
  console.log("console errors:", errors);
});
