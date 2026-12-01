import { defineConfig, devices } from "@playwright/test";

// Runs against the production build served by the real Worker with local D1. Fixture mode only: no API key is ever set here.
const PORT = 8797; // 8799 belongs to the ChangeProof fixture app when both suites run on one machine
export default defineConfig({
  testDir: "e2e",
  fullyParallel: false,
  workers: 1,
  reporter: [["list"]],
  timeout: 45_000,
  use: { baseURL: process.env.E2E_BASE_URL ?? `http://localhost:${PORT}`, trace: "retain-on-failure" },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } } },
    { name: "webkit", use: { ...devices["Desktop Safari"], viewport: { width: 1440, height: 900 } } },
  ],
  // E2E_BASE_URL points the same tests at a deployed site (no local server is started).
  webServer: process.env.E2E_BASE_URL ? undefined : {
    // A fresh local database for every run, kept apart from the one `npm run dev` uses: the demo cap (400 workspaces)
    // and the rate limits are real, and a database that outlives test runs would eventually trip them.
    command: `node scripts/ensure-dev-vars.mjs && npm run build && rm -rf .wrangler/e2e && wrangler d1 migrations apply bidpilot --local --persist-to .wrangler/e2e && wrangler dev --port ${PORT} --persist-to .wrangler/e2e`,
    url: `http://localhost:${PORT}/`, reuseExistingServer: false, timeout: 120_000,
  },
});
