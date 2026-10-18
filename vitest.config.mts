import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    // Database suites reset the schema of the database they run against; this gives each worker its
    // own database, so the files can run in parallel (tests/setup-database.ts).
    setupFiles: ["tests/setup-database.ts"],
    // Vitest's 5 s default is measured on an idle box. On this host CI runs beside the production
    // containers and up to five other CI runs, and the timeout-sensitive suites (midtrans-payments,
    // db-migrations, counter-api, counter-realtime) are the ones that wait on a real PostgreSQL
    // lock, a real migration replay or a real spooler tick. Measured 2026-10-18: with three
    // concurrent full suites on 8 cores, midtrans failed 7 tests and db-migrations failed at
    // 5019 ms while every one of them passes alone in 2-8 s. A timeout is not a hang here; it is
    // the machine being busy. 30 s still fails a genuine hang, and the assertions themselves are
    // unchanged.
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
