// Starts the production build the way it runs in Docker (the standalone server.js), against the E2E
// database, after rebuilding that database. Playwright starts this as its web server (playwright.config.ts).
// Needs `npm run build` first. The Counter live socket keeps its default port (COUNTER_LIVE_PORT), which
// the build bakes into its rewrite.
import { spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync } from "node:fs";
import path from "node:path";
import { e2eDatabaseUrl, E2E_CRON_SECRET, E2E_PORT } from "../e2e/env.ts";

const root = process.cwd();
const standalone = path.join(root, ".next/standalone");
if (!existsSync(path.join(standalone, "server.js"))) {
  console.error("No production build. Run `npm run build` before the E2E tests.");
  process.exit(1);
}
// The Dockerfile copies these next to server.js; the standalone output leaves them out.
cpSync(path.join(root, ".next/static"), path.join(standalone, ".next/static"), { recursive: true });
cpSync(path.join(root, "public"), path.join(standalone, "public"), { recursive: true });

const prepare = spawnSync("npx", ["tsx", "scripts/e2e-prepare.mts"], { stdio: "inherit", env: process.env });
if (prepare.status !== 0) process.exit(prepare.status ?? 1);

const server = spawn(process.execPath, ["server.js"], {
  cwd: standalone,
  stdio: "inherit",
  env: {
    ...process.env,
    NODE_ENV: "production",
    PORT: String(E2E_PORT),
    HOSTNAME: "127.0.0.1",
    DATABASE_URL: e2eDatabaseUrl(),
    CRM_CRON_SECRET: E2E_CRON_SECRET,
  },
});
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => server.kill(signal));
server.on("exit", (code) => process.exit(code ?? 0));
