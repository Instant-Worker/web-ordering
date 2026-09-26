import path from "node:path";
import { Client } from "pg";
import { migrate } from "../src/server/db/migrations.ts";

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  console.error("DATABASE_URL is not set.");
  process.exit(1);
}

const client = new Client({ connectionString });
await client.connect();
try {
  const applied = await migrate(client, path.join(process.cwd(), "db/migrations"));
  console.log(applied.length ? `Applied: ${applied.join(", ")}` : "Database is up to date.");
} finally {
  await client.end();
}
