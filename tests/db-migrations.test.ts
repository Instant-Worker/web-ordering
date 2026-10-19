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

/**
 * The migration that owns close_business_day: every part of the day close is in it. 0058 (review of
 * #235) combined the bodies; 0071 (review 5566191809) starts from 0058 and closes a cash refund on the
 * day whose drawer gave it.
 */
const DAY_CLOSE_OWNER = "0071_close_business_day_refund_shift.sql";
const DAY_CLOSE_PARTS = ["'is_test'", "daily_closing_edc_terminals", "r.shift_id", "r.shift_id IN (SELECT id FROM _day_shifts)"];

/**
 * Structural, not a frozen list: a sibling body that sorts before the owner is allowed, a definer after it
 * is not, and the owner must carry every part. A later change to the day close starts from the owner's body,
 * keeps the parts and moves DAY_CLOSE_OWNER.
 */
function dayCloseOwnerProblems(migrations: readonly MigrationFile[]): string[] {
  const definers = migrations.filter((m) => definesFunction(m.sql, "close_business_day"));
  const problems = definers.filter((m) => m.name > DAY_CLOSE_OWNER).map((m) => `${m.name} defines close_business_day after ${DAY_CLOSE_OWNER}`);
  const owner = definers.find((m) => m.name === DAY_CLOSE_OWNER);
  if (!owner) return [...problems, `${DAY_CLOSE_OWNER} does not define close_business_day`];
  return [...problems, ...DAY_CLOSE_PARTS.filter((part) => !owner.sql.includes(part)).map((part) => `${DAY_CLOSE_OWNER} lacks ${part}`)];
}

/**
 * The SQL with only its code kept: one pass over the text that tracks where it is, so an opener inside
 * a comment or a string is never read as one (review of #325). Strings ('…' with the '' escape) become
 * '', `$tag$` bodies become $$, `--` comments and block comments (nested, as PostgreSQL allows) become a
 * space, and quoted identifiers stay as they are (a doubled "" inside one closes it and opens the next
 * at once, so the scan stays in step). An unterminated body or string runs to the end of the file: every
 * definer after it is unseen, so the guard over-reports rather than hides one. E'…' backslash escapes
 * are not handled; no migration uses them.
 */
function statementsOnly(sql: string): string {
  let out = "";
  let i = 0;
  while (i < sql.length) {
    const c = sql[i];
    const next = sql[i + 1];
    if (c === "-" && next === "-") {
      const end = sql.indexOf("\n", i);
      i = end === -1 ? sql.length : end;
      out += " ";
    } else if (c === "/" && next === "*") {
      let depth = 1;
      i += 2;
      while (i < sql.length && depth > 0) {
        if (sql[i] === "/" && sql[i + 1] === "*") (depth += 1), (i += 2);
        else if (sql[i] === "*" && sql[i + 1] === "/") (depth -= 1), (i += 2);
        else i += 1;
      }
      out += " ";
    } else if (c === "'") {
      i += 1;
      while (i < sql.length) {
        if (sql[i] === "'" && sql[i + 1] === "'") i += 2;
        else if (sql[i] === "'") break;
        else i += 1;
      }
      i += 1;
      out += "''";
    } else if (c === '"') {
      const end = sql.indexOf('"', i + 1);
      const stop = end === -1 ? sql.length : end + 1;
      out += sql.slice(i, stop);
      i = stop;
    } else if (c === "$" && !/[A-Za-z0-9_$]/.test(sql[i - 1] ?? "")) {
      const tag = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(sql.slice(i));
      if (!tag) {
        out += c;
        i += 1;
        continue;
      }
      const close = sql.indexOf(tag[0], i + tag[0].length);
      i = close === -1 ? sql.length : close + tag[0].length;
      out += "$$";
    } else {
      out += c;
      i += 1;
    }
  }
  return out;
}

/**
 * Whether a migration defines the function `name`: with or without OR REPLACE, any spacing between
 * keywords and around the name, the name schema-qualified (`public.`) or quoted (review of #315). A
 * definer written in a comment or inside a `$$` body does not count (review of #319).
 */
function definesFunction(sql: string, name: string): boolean {
  return new RegExp(`CREATE\\s+(OR\\s+REPLACE\\s+)?FUNCTION\\s+("?public"?\\.)?"?${name}"?\\s*\\(`, "i").test(statementsOnly(sql));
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

  it("keeps 0071 as the last body of close_business_day, so the day close keeps all its parts (0058, review of #235; 0071, review 5566191809)", async () => {
    expect(dayCloseOwnerProblems(await readMigrations(migrationsDir))).toEqual([]);
  });

  it("defines brand_name_taken_check only in 0061 and 0064, so no later migration replaces the brand guard unseen (review of #300)", async () => {
    // A later change to the guard starts from 0064's body and adds its file here, with saveBrand
    // (src/server/brand/brand.ts) and renameMerchant (src/server/platform/merchants.ts) kept in step.
    const definers = (await readMigrations(migrationsDir)).filter((m) => definesFunction(m.sql, "brand_name_taken_check"));
    expect(definers.map((m) => m.name)).toEqual(["0061_brand_name_unique_across.sql", "0064_brand_name_shown_guard.sql"]);
  });

  it("finds a definer however it is written: schema-qualified, quoted, spaced or on several lines (review of #315)", () => {
    for (const sql of [
      "CREATE OR REPLACE FUNCTION brand_name_taken_check() RETURNS trigger",
      "CREATE FUNCTION public.brand_name_taken_check() RETURNS trigger",
      'create or replace function "public"."brand_name_taken_check" () returns trigger',
      "CREATE  OR\n  REPLACE FUNCTION\n  brand_name_taken_check\n(",
    ]) {
      expect(definesFunction(sql, "brand_name_taken_check"), sql).toBe(true);
    }
    expect(definesFunction("SELECT brand_name_taken_check()", "brand_name_taken_check")).toBe(false);
    // In a comment or inside another function's body it is text, not a definer (review of #319).
    expect(definesFunction("-- CREATE OR REPLACE FUNCTION brand_name_taken_check() was 0061's\nSELECT 1;", "brand_name_taken_check")).toBe(false);
    expect(definesFunction("/* CREATE FUNCTION brand_name_taken_check() */ SELECT 1;", "brand_name_taken_check")).toBe(false);
    expect(definesFunction("CREATE FUNCTION other() RETURNS text LANGUAGE sql AS $$ SELECT 'CREATE FUNCTION brand_name_taken_check()' $$;", "brand_name_taken_check")).toBe(false);
    expect(definesFunction("CREATE FUNCTION other() RETURNS void AS $body$ BEGIN -- CREATE FUNCTION brand_name_taken_check(\n END $body$;", "brand_name_taken_check")).toBe(false);
    // A real definer after a body that mentions it still counts.
    expect(definesFunction("CREATE FUNCTION other() AS $$ x $$;\nCREATE OR REPLACE FUNCTION brand_name_taken_check() RETURNS trigger AS $$ BEGIN RETURN NEW; END $$;", "brand_name_taken_check")).toBe(true);
    expect(definesFunction("CREATE FUNCTION brand_name_taken_check_v2()", "brand_name_taken_check")).toBe(false);
    // A comment or a string that mentions an opener does not swallow the definer after it (review of #325).
    const definer = "CREATE OR REPLACE FUNCTION public.close_business_day(p_store uuid) RETURNS void AS $$ BEGIN END $$;";
    for (const sql of [
      `-- the body is $$ quoted\n${definer}`,
      `-- the body is /* commented\n${definer}\n/* end */`,
      `SELECT '-- not a comment'; ${definer}`,
      `SELECT 'it''s $$ text'; ${definer}`,
      `SELECT '/* not a block'; ${definer} /* end */`,
      // A doubled quote inside a quoted identifier keeps the scan in step (review of #333).
      `SELECT 1 AS "a""--b"; ${definer}`,
    ]) {
      expect(definesFunction(sql, "close_business_day"), sql).toBe(true);
    }
    expect(definesFunction("SELECT 'CREATE FUNCTION close_business_day(';", "close_business_day")).toBe(false);
    expect(dayCloseOwnerProblems([file("0072_close_again.sql", "CREATE OR REPLACE FUNCTION public.close_business_day (p_store uuid)")])).toContain(
      `0072_close_again.sql defines close_business_day after ${DAY_CLOSE_OWNER}`,
    );
  });

  it("lets a sibling body sort before the owner but refuses one after it, or a last body missing a part", () => {
    const body = (parts: string) => `CREATE OR REPLACE FUNCTION close_business_day(p_store uuid) ${parts}`;
    const full = body(DAY_CLOSE_PARTS.join(" "));
    const owner = file(DAY_CLOSE_OWNER, full);
    // Earlier bodies (0021, #208's 0050, 0058) sort before the owner: main stays green.
    expect(
      dayCloseOwnerProblems([file("0021_crm_review_fixes.sql", body("")), file("0050_edc_terminals.sql", body("")), file("0058_close_business_day_combined.sql", body("r.shift_id")), owner]),
    ).toEqual([]);
    expect(dayCloseOwnerProblems([owner, file("0072_close_again.sql", body("r.shift_id"))])).toEqual([`0072_close_again.sql defines close_business_day after ${DAY_CLOSE_OWNER}`]);
    // 0058's body as the last one would put a later day's cash refund back on the day of the payment.
    expect(dayCloseOwnerProblems([file(DAY_CLOSE_OWNER, body("'is_test' daily_closing_edc_terminals r.shift_id"))])).toEqual([
      `${DAY_CLOSE_OWNER} lacks r.shift_id IN (SELECT id FROM _day_shifts)`,
    ]);
    expect(dayCloseOwnerProblems([file(DAY_CLOSE_OWNER, body("r.shift_id"))])).toEqual([
      `${DAY_CLOSE_OWNER} lacks 'is_test'`,
      `${DAY_CLOSE_OWNER} lacks daily_closing_edc_terminals`,
      `${DAY_CLOSE_OWNER} lacks r.shift_id IN (SELECT id FROM _day_shifts)`,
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
