import path from "node:path";
import { Client } from "pg";
import { describe, expect, it } from "vitest";
import {
  checksumOf,
  migrate,
  pendingMigrations,
  readMigrations,
  type MigrationFile,
} from "@/server/db/migrations";

const migrationsDir = path.join(process.cwd(), "db/migrations");

function file(name: string, sql: string): MigrationFile {
  return { name, sql, checksum: checksumOf(sql) };
}

describe("pendingMigrations", () => {
  const files = [file("0001_a.sql", "select 1"), file("0002_b.sql", "select 2")];

  it("returns files that have not been applied, in order", () => {
    const pending = pendingMigrations(files, [{ name: "0001_a.sql", checksum: checksumOf("select 1") }]);
    expect(pending.map((migration) => migration.name)).toEqual(["0002_b.sql"]);
  });

  it("refuses an applied migration that was edited", () => {
    expect(() => pendingMigrations(files, [{ name: "0001_a.sql", checksum: checksumOf("select 0") }])).toThrow(
      "was edited",
    );
  });

  it("refuses an applied migration that was removed", () => {
    expect(() => pendingMigrations(files, [{ name: "0000_gone.sql", checksum: "x" }])).toThrow("is missing");
  });
});

describe("db/migrations", () => {
  it("contains correctly named files in order", async () => {
    const migrations = await readMigrations(migrationsDir);
    expect(migrations.map((migration) => migration.name).slice(0, 2)).toEqual([
      "0001_initial_schema.sql",
      "0002_reference_data.sql",
    ]);
  });
});

// Runs only with a disposable database: TEST_DATABASE_URL=postgres://... npm test
const testDatabaseUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!testDatabaseUrl)("migrate against PostgreSQL", () => {
  it("applies every migration once and leaves the schema usable", async () => {
    const client = new Client({ connectionString: testDatabaseUrl });
    await client.connect();
    try {
      await client.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
      const first = await migrate(client, migrationsDir);
      const second = await migrate(client, migrationsDir);

      expect(first.length).toBeGreaterThanOrEqual(2);
      expect(second).toEqual([]);

      const { rows } = await client.query<{ count: string }>(
        "SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'",
      );
      expect(Number(rows[0].count)).toBeGreaterThanOrEqual(59);
    } finally {
      await client.end();
    }
  });
});
