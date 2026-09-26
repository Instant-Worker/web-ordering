import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { Client } from "pg";
import { seedDemoMenu } from "./seed-demo-menu.mts";

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  console.error("DATABASE_URL is not set.");
  process.exit(1);
}
if (process.env.NODE_ENV === "production") {
  console.error("Seeds are development fixtures and must not run in production.");
  process.exit(1);
}

const directory = path.join(process.cwd(), "db/seeds");
const files = (await readdir(directory)).filter((entry) => entry.endsWith(".sql")).sort();

const client = new Client({ connectionString });
await client.connect();
try {
  for (const file of files) {
    await client.query(await readFile(path.join(directory, file), "utf8"));
    console.log(`Seeded: ${file}`);
  }
  if (await seedDemoMenu(client)) console.log("Seeded: Nostro demo menu");
} finally {
  await client.end();
}
