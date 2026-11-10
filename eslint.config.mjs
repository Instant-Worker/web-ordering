import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

export default defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    // docs/principles/code.md C1: no `any`; use `unknown` and narrow, or validate at the boundary.
    rules: { "@typescript-eslint/no-explicit-any": "error" },
  },
  globalIgnores([".next/**", "out/**", "build/**", "next-env.d.ts", "jobs/**", "services/**"]),
]);
