import { defineConfig } from "@playwright/test";

const PORT = Number(process.env.E2E_PORT ?? 4311);

/** Starts its own copy with its own database, so it never touches a demo that is already running. */
export default defineConfig({
  testDir: "e2e",
  timeout: 120_000,
  retries: 0,
  workers: 1,
  reporter: "list",
  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: "retain-on-failure",
    // Uses the Chrome that is installed on a normal computer; CI downloads its own Chromium.
    ...(process.env.CI ? {} : { channel: "chrome" }),
  },
  webServer: {
    command: "node scripts/demo.mjs --fresh",
    url: `http://localhost:${PORT}/api/health`,
    env: { PORT: String(PORT), DATA_DIR: ".data/e2e-copies" },
    timeout: 300_000,
    reuseExistingServer: false,
    gracefulShutdown: { signal: "SIGTERM", timeout: 5_000 },
  },
});
