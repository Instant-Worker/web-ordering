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

/** The migration that owns close_business_day (0058, review of #235): every part of the day close is in it. */
const DAY_CLOSE_OWNER = "0058_close_business_day_combined.sql";
const DAY_CLOSE_PARTS = ["'is_test'", "daily_closing_edc_terminals", "r.shift_id"];

/**
 * Structural, not a frozen list: a sibling body that sorts before 0058 is allowed, a definer after it is
 * not, and the owner must carry every part. A later change to the day close starts from 0058's body,
 * keeps the parts and moves DAY_CLOSE_OWNER.
 */
const DEFINES_DAY_CLOSE = /CREATE (OR REPLACE )?FUNCTION close_business_day\(/i;

function dayCloseOwnerProblems(migrations: readonly MigrationFile[]): string[] {
  const definers = migrations.filter((m) => DEFINES_DAY_CLOSE.test(m.sql));
  const problems = definers.filter((m) => m.name > DAY_CLOSE_OWNER).map((m) => `${m.name} defines close_business_day after ${DAY_CLOSE_OWNER}`);
  const owner = definers.find((m) => m.name === DAY_CLOSE_OWNER);
  if (!owner) return [...problems, `${DAY_CLOSE_OWNER} does not define close_business_day`];
  // The parts are looked for in the function, not the file: the header comment names them too (review of #298).
  const body = owner.sql.slice(owner.sql.search(DEFINES_DAY_CLOSE));
  return [...problems, ...DAY_CLOSE_PARTS.filter((part) => !body.includes(part)).map((part) => `${DAY_CLOSE_OWNER} lacks ${part}`)];
}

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

  it("keeps 0058 as the last body of close_business_day, so the day close keeps all its parts (0058, review of #235)", async () => {
    expect(dayCloseOwnerProblems(await readMigrations(migrationsDir))).toEqual([]);
  });

  it("lets a sibling body sort before 0058 but refuses one after it, or a last body missing a part", () => {
    const body = (parts: string) => `CREATE OR REPLACE FUNCTION close_business_day(p_store uuid) ${parts}`;
    const full = body("'is_test' daily_closing_edc_terminals r.shift_id");
    const owner = file("0058_close_business_day_combined.sql", full);
    // #208 landing with its own body, before 0058 in name order: main stays green.
    expect(dayCloseOwnerProblems([file("0021_crm_review_fixes.sql", body("")), file("0050_edc_terminals.sql", body("")), owner])).toEqual([]);
    expect(dayCloseOwnerProblems([owner, file("0070_close_again.sql", body("r.shift_id"))])).toEqual([
      "0070_close_again.sql defines close_business_day after 0058_close_business_day_combined.sql",
    ]);
    expect(dayCloseOwnerProblems([file("0058_close_business_day_combined.sql", body("r.shift_id"))])).toEqual([
      "0058_close_business_day_combined.sql lacks 'is_test'",
      "0058_close_business_day_combined.sql lacks daily_closing_edc_terminals",
    ]);
    // A header comment that names every part does not stand in for a body without the EDC rows.
    const header = "-- adds 'is_test', the daily_closing_edc_terminals rows and r.shift_id\n";
    expect(dayCloseOwnerProblems([file("0058_close_business_day_combined.sql", header + body("'is_test' r.shift_id"))])).toEqual([
      "0058_close_business_day_combined.sql lacks daily_closing_edc_terminals",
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
