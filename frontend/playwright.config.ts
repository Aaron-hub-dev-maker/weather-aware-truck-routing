import { defineConfig, devices } from "@playwright/test";

/** E2E runs against the *production* build (vite preview). The API is
 * intercepted with a recorded real response, so runs are deterministic.
 * Chromium's new headless mode with GPU rasterisation is used so frame-time
 * checks reflect real hardware rather than CPU-only software GL. */
const gpu = ["--enable-gpu", "--ignore-gpu-blocklist", "--use-angle=default", "--enable-unsafe-webgpu"];

export default defineConfig({
  testDir: "./e2e",
  timeout: 60_000,
  fullyParallel: true,
  // each browser runs a GPU-backed WebGL map plus the wind-particle canvas;
  // more than two at once saturates a laptop GPU and stalls the first wave
  workers: 2,
  retries: process.env.CI ? 1 : 0,
  reporter: [["list"]],
  use: {
    baseURL: "http://localhost:4173",
    trace: "retain-on-failure",
    channel: "chromium",
    launchOptions: { args: process.env.CI ? ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] : gpu },
  },
  projects: [
    { name: "desktop", testIgnore: /perf-budget/, use: { ...devices["Desktop Chrome"], channel: "chromium", viewport: { width: 1440, height: 900 } } },
    { name: "mobile", testIgnore: /perf-budget/, use: { ...devices["Pixel 7"], channel: "chromium" } },
    // timing checks run last and alone (see e2e/perf-budget.spec.ts)
    {
      name: "perf",
      testMatch: /perf-budget/,
      dependencies: ["desktop", "mobile"],
      fullyParallel: false,
      use: { ...devices["Desktop Chrome"], channel: "chromium", viewport: { width: 1440, height: 900 } },
    },
  ],
  webServer: {
    command: "npm run build && npx vite preview --port 4173 --strictPort",
    url: "http://localhost:4173",
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  },
});
