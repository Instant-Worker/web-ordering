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
    // Database suites share one disposable database and reset its schema, so they must not overlap.
    fileParallelism: !process.env.TEST_DATABASE_URL,
  },
});
