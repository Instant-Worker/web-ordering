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
  },
});
