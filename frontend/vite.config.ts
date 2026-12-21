/// <reference types="vitest/config" />
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  build: {
    target: "es2022",
    // maplibre (~1 MB, 268 kB gzip) is lazy-loaded in its own cached chunk
    chunkSizeWarningLimit: 1100,
    rollupOptions: {
      output: {
        // keep the ~800 kB map engine in its own long-cached chunk
        manualChunks: (id) => (id.includes("maplibre-gl") ? "maplibre" : undefined),
      },
    },
  },
  test: {
    environment: "jsdom",
    globals: true,
    setupFiles: ["./src/test/setup.ts"],
    include: ["src/**/*.test.{ts,tsx}"],
    css: false,
    testTimeout: 20_000, // jsdom + userEvent on slow CI runners
  },
});
