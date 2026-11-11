import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { migrate, splitStatements } from "@/server/db/migrations";

// Runs only with a disposable database: TEST_DATABASE_URL=postgres://... npm test
const testDatabaseUrl = process.env.TEST_DATABASE_URL;

describe("splitStatements", () => {
  it("keeps a semicolon inside a dollar-quoted body and a string in its own statement", () => {
    const sql = `CREATE FUNCTION f() RETURNS int AS $$ SELECT 1; $$ LANGUAGE sql;
      INSERT INTO t VALUES ('a;b'); -- trailing; comment
      SELECT 2;`;
    expect(splitStatements(sql)).toHaveLength(3);
  });

  it("ignores a semicolon inside a nested block comment, as PostgreSQL nests them", () => {
    expect(splitStatements("/* outer /* inner; */ still; */ SELECT 1;")).toEqual(["/* outer /* inner; */ still; */ SELECT 1"]);
  });
});

/**
 * A `-- servana:no-transaction` file runs outside a transaction, one statement at a time, so it can
 * build an index CONCURRENTLY (issue #304). A failed build leaves no schema_migrations row and no
 * INVALID index behind, so the rerun works.
 */
describe.skipIf(!testDatabaseUrl)("migrations with -- servana:no-transaction", () => {
  let client: Client;
  let directory: string;

  const write = (name: string, sql: string) => writeFile(path.join(directory, name), sql);

  const appliedNames = async () => {
    const { rows } = await client.query<{ name: string }>("SELECT name FROM schema_migrations ORDER BY name");
    return rows.map((row) => row.name);
  };

  const invalidIndexes = async () => {
    const { rows } = await client.query<{ name: string }>(
      "SELECT indexrelid::regclass::text AS name FROM pg_index WHERE NOT indisvalid",
    );
    return rows.map((row) => row.name);
  };

  beforeAll(async () => {
    client = new Client({ connectionString: testDatabaseUrl });
    await client.connect();
    await client.query("SET client_min_messages = warning; DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
    directory = await mkdtemp(path.join(os.tmpdir(), "migrations-nt-"));
  });

  afterAll(async () => {
    await client?.end();
    if (directory) await rm(directory, { recursive: true, force: true });
  });

  it("builds an index CONCURRENTLY and records the file once", async () => {
    await write(
      "0001_nt_ok.sql",
      `-- servana:no-transaction
CREATE TABLE nt_ok (id int PRIMARY KEY, v int);
CREATE INDEX CONCURRENTLY nt_ok_v ON nt_ok (v);
`,
    );
    await expect(migrate(client, directory)).resolves.toEqual(["0001_nt_ok.sql"]);
    expect(await appliedNames()).toEqual(["0001_nt_ok.sql"]);
    const { rows } = await client.query<{ indisvalid: boolean }>(
      "SELECT indisvalid FROM pg_index WHERE indexrelid = 'nt_ok_v'::regclass",
    );
    expect(rows).toEqual([{ indisvalid: true }]);
  });

  it("records nothing and drops the INVALID index when a concurrent build fails", async () => {
    await client.query("CREATE TABLE nt_fail (id int PRIMARY KEY, v int); INSERT INTO nt_fail VALUES (1, 1), (2, 1)");
    await write(
      "0002_nt_fail.sql",
      `-- servana:no-transaction
CREATE TABLE IF NOT EXISTS nt_fail (id int PRIMARY KEY, v int);
CREATE UNIQUE INDEX CONCURRENTLY nt_fail_v ON nt_fail (v);
`,
    );
    await expect(migrate(client, directory)).rejects.toThrow(/0002_nt_fail\.sql failed: .*nt_fail_v/);
    expect(await appliedNames()).toEqual(["0001_nt_ok.sql"]);
    expect(await invalidIndexes()).toEqual([]);
  });

  it("applies the same file on a rerun once the data allows it", async () => {
    await client.query("DELETE FROM nt_fail WHERE id = 2");
    await expect(migrate(client, directory)).resolves.toEqual(["0002_nt_fail.sql"]);
    expect(await appliedNames()).toEqual(["0001_nt_ok.sql", "0002_nt_fail.sql"]);
    expect(await invalidIndexes()).toEqual([]);
  });
});
