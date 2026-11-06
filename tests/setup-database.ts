// ESB is off by default (ADR-100); the suites of the ESB code run with it on, tests/pos-runner.test.ts turns it off.
process.env.ESB_ENABLED = "1";

import { Client } from "pg";

// Every database-backed suite drops and rebuilds the `public` schema of TEST_DATABASE_URL, so two
// files must never share one database. Instead of running the files one at a time, each vitest
// worker gets its own database next to the one given (`<name>_w<pool id>`), created on first use,
// and the suites run in parallel. A worker runs its files one after another, so a database still
// has one owner at a time.
const base = (process.env.TEST_DATABASE_BASE_URL ??= process.env.TEST_DATABASE_URL);

if (base) {
  const url = new URL(base);
  const name = `${decodeURIComponent(url.pathname.slice(1))}_w${process.env.VITEST_POOL_ID ?? "1"}`;
  const admin = new Client({ connectionString: base });
  await admin.connect();
  try {
    const found = await admin.query("SELECT 1 FROM pg_database WHERE datname = $1", [name]);
    if (found.rowCount === 0) {
      await admin.query(`CREATE DATABASE "${name.replaceAll('"', '""')}"`).catch((error: { code?: string }) => {
        if (error.code !== "42P04") throw error; // created by a parallel worker in the meantime
      });
    }
  } finally {
    await admin.end();
  }
  url.pathname = `/${encodeURIComponent(name)}`;
  process.env.TEST_DATABASE_URL = url.toString();
}
