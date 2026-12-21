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
  workers: process.env.CI ? 2 : 3,
  retries: process.env.CI ? 1 : 0,
  reporter: [["list"]],
  use: {
    baseURL: "http://localhost:4173",
    trace: "retain-on-failure",
    channel: "chromium",
    launchOptions: { args: process.env.CI ? ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] : gpu },
  },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"], channel: "chromium", viewport: { width: 1440, height: 900 } } },
    { name: "mobile", use: { ...devices["Pixel 7"], channel: "chromium" } },
  ],
  webServer: {
    command: "npm run build && npx vite preview --port 4173 --strictPort",
    url: "http://localhost:4173",
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  },
});
