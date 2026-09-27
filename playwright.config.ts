import { defineConfig, devices } from "@playwright/test";
import { E2E_BASE_URL } from "./e2e/env";

/*
 * End-to-end tests (e2e/README.md): the production build against a real PostgreSQL database, driven
 * through Servana Studio, Servana Order, Servana Counter and the CRM scheduler endpoint, in that order.
 * The specs share one database and build on each other, so they run one at a time.
 */
export default defineConfig({
  testDir: "e2e",
  // e2e/live runs against a deployed server instead (playwright.live.config.ts).
  testIgnore: "live/**",
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: 0,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: process.env.CI ? [["list"], ["html", { open: "never", outputFolder: "reports/e2e" }]] : "list",
  use: {
    baseURL: E2E_BASE_URL,
    locale: "id-ID",
    timezoneId: "Asia/Jakarta",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    launchOptions: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE } : {},
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    command: "npx tsx scripts/e2e-server.mts",
    url: `${E2E_BASE_URL}/admin/login`,
    reuseExistingServer: false,
    timeout: 180_000,
    stdout: "pipe",
    stderr: "pipe",
  },
});
