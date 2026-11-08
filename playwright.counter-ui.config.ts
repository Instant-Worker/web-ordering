import { defineConfig, devices } from "@playwright/test";

/*
 * Servana Kasir's screens on the two devices (KSR-01): Sunmi V2 (360x640, upright) and Sunmi T (1280x800,
 * landscape), against a fake API (e2e/counter-ui/fixtures.ts). No database. Screenshots go to
 * reports/counter-ui for the owner and the designer to review. An emulated viewport does not replace
 * the real device: printers, cash drawer, second screen and a screen that sleeps are tested on the Sunmi.
 *
 *   npx playwright test -c playwright.counter-ui.config.ts
 */
const PORT = 3107;

export default defineConfig({
  testDir: "e2e/counter-ui",
  fullyParallel: true,
  workers: 2,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  reporter: "list",
  use: {
    baseURL: `http://localhost:${PORT}`,
    locale: "id-ID",
    timezoneId: "Asia/Jakarta",
    launchOptions: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE } : {},
  },
  projects: [
    { name: "V2-360x640", use: { ...devices["Pixel 5"], viewport: { width: 360, height: 640 }, deviceScaleFactor: 2, hasTouch: true } },
    { name: "T-1280x800", use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 800 }, hasTouch: true } },
  ],
  webServer: {
    command: `npx next dev -p ${PORT}`,
    url: `http://localhost:${PORT}/counter`,
    reuseExistingServer: true,
    timeout: 240_000,
  },
});
