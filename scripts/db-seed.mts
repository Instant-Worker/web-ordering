import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { Client } from "pg";
import { STARTER_ROLES } from "../src/server/staff/roles";
import { seedDemoMenu } from "./seed-demo-menu.mts";
import { seedDemoRecipes } from "./seed-demo-recipes.mts";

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
  if (await seedDemoRecipes(client)) console.log("Seeded: Nostro demo ingredients and recipes");
  // The starting roles a new merchant gets at sign-up, for the seeded merchants too.
  for (const role of STARTER_ROLES) {
    await client.query(
      `WITH added AS (
         INSERT INTO roles (merchant_id, name, description)
         SELECT id, $1, $2 FROM merchants
         ON CONFLICT (merchant_id, name) DO NOTHING
         RETURNING id
       )
       INSERT INTO role_permissions (role_id, permission_code) SELECT added.id, code FROM added, unnest($3::text[]) AS code`,
      [role.name, role.description, role.permissions],
    );
  }
} finally {
  await client.end();
}
