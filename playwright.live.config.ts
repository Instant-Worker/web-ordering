import { defineConfig, devices } from "@playwright/test";

/*
 * The smoke test for a deployed Servana (e2e/live, e2e/README.md). It runs against E2E_BASE_URL,
 * starts no server and resets nothing: every run signs up its own merchant.
 */
const baseURL = process.env.E2E_BASE_URL;
if (!baseURL) throw new Error("E2E_BASE_URL is not set. Point it at the deployed Servana, e.g. https://servana.example.com.");

export default defineConfig({
  testDir: "e2e/live",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  reporter: "list",
  use: {
    baseURL,
    locale: "id-ID",
    timezoneId: "Asia/Jakarta",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    launchOptions: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE } : {},
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
});
