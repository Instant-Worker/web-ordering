// Rebuilds the E2E database from scratch: drops the public schema, applies every migration, loads the
// dev seed (Nostro Cafe, store TBT, tables 1 and 2, the demo menu) and creates the Owner the specs sign
// in as. Everything else a store needs (payment timing, cash, charges, customizations, devices) is set
// up through Servana Studio by the specs themselves.
//
//   E2E_DATABASE_URL=postgres://… npm run e2e:prepare
//
// It refuses to run without E2E_DATABASE_URL or with NODE_ENV=production, because it wipes the database.
import { spawnSync } from "node:child_process";
import path from "node:path";
import { Client } from "pg";
import { migrate } from "../src/server/db/migrations.ts";
import { e2eDatabaseUrl, MERCHANT_SLUG, OWNER } from "../e2e/env.ts";

if (process.env.NODE_ENV === "production") {
  console.error("The E2E database reset must not run in production.");
  process.exit(1);
}
const connectionString = e2eDatabaseUrl();

const client = new Client({ connectionString });
await client.connect();
try {
  await client.query("SET client_min_messages = warning; DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
  const applied = await migrate(client, path.join(process.cwd(), "db/migrations"));
  console.log(`e2e: applied ${applied.length} migrations`);
} finally {
  await client.end();
}

const run = (script: string, args: string[], env: Record<string, string> = {}) => {
  const result = spawnSync("npx", ["tsx", `scripts/${script}`, ...args], {
    stdio: "inherit",
    env: { ...process.env, DATABASE_URL: connectionString, ...env },
  });
  if (result.status !== 0) throw new Error(`${script} failed`);
};
run("db-seed.mts", []);
run("admin-create-user.mts", ["--email", OWNER.email, "--name", OWNER.name, "--merchant", MERCHANT_SLUG, "--role", "Owner"], {
  ADMIN_PASSWORD: OWNER.password,
});
