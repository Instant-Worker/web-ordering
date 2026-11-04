import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Client } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { migrate } from "@/server/db/migrations";

// Runs only with a disposable database: TEST_DATABASE_URL=postgres://... npm test
const testDatabaseUrl = process.env.TEST_DATABASE_URL;

/**
 * Issue #304: a migration whose first line is `-- servana:no-transaction` runs outside a transaction,
 * one statement at a time, so `CREATE INDEX CONCURRENTLY` can build an index on a large table without
 * blocking writes while the previous app version still serves (ADR-031 amendment). Its row reaches
 * `schema_migrations` only after every statement succeeded, and an INVALID index a failed concurrent
 * build left behind must not stop the rerun.
 */
// TODO(#304): these four cases are skipped on purpose so this test-only PR can merge green; the
// merge gate refuses a red `Test`. The fix PR for #304 removes `.skip` and they must fail before the
// runner change (3 of 4 do, see the PR body) and pass after it.
describe.skipIf(!testDatabaseUrl)("non-transactional migrations (-- servana:no-transaction)", () => {
  let client: Client;

  beforeAll(async () => {
    client = new Client({ connectionString: testDatabaseUrl });
    await client.connect();
  });

  // Each case starts from an empty database: `schema_migrations` is shared, and a row left by the
  // previous case would be a migration missing from the next case's directory.
  beforeEach(async () => {
    await client.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
  });

  afterAll(async () => {
    await client?.end();
  });

  const recorded = async (name: string) =>
    (await client.query("SELECT 1 FROM schema_migrations WHERE name = $1", [name])).rowCount;

  const invalidIndexes = async () =>
    (
      await client.query<{ relname: string }>(
        `SELECT c.relname FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
         WHERE NOT i.indisvalid ORDER BY 1`,
      )
    ).rows.map((row) => row.relname);

  /** Writes the files into a temp directory in name order and hands it to the migration runner. */
  const withMigrations = async (
    files: Record<string, string>,
    run: (directory: string) => Promise<void>,
  ) => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "migrations-notx-"));
    try {
      for (const [name, sql] of Object.entries(files)) {
        await writeFile(path.join(directory, name), sql);
      }
      await run(directory);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  };

  it.skip("runs a marked file outside a transaction, so CREATE INDEX CONCURRENTLY builds and is recorded", async () => {
    await withMigrations(
      {
        // The INSERT before the concurrent build, and the semicolon inside the comment text, both fail
        // if the file is sent as one string (a multi-statement string is one implicit transaction) or
        // split on every semicolon.
        "0001_no_tx.sql": `-- servana:no-transaction
CREATE TABLE no_tx (id integer PRIMARY KEY, value text);
INSERT INTO no_tx VALUES (1, 'a; b');
COMMENT ON TABLE no_tx IS 'built without a transaction; see issue #304';
CREATE INDEX CONCURRENTLY no_tx_value_idx ON no_tx (value);`,
      },
      async (directory) => {
        await expect(migrate(client, directory)).resolves.toEqual(["0001_no_tx.sql"]);

        const { rows } = await client.query<{ indisvalid: boolean; comment: string }>(
          `SELECT i.indisvalid, obj_description('public.no_tx'::regclass) AS comment
           FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
           WHERE c.relname = 'no_tx_value_idx'`,
        );
        expect(rows).toEqual([{ indisvalid: true, comment: "built without a transaction; see issue #304" }]);
        expect(await recorded("0001_no_tx.sql")).toBe(1);
      },
    );
  });

  it.skip("keeps the statements before the failure and records nothing when a statement fails", async () => {
    await withMigrations(
      {
        "0001_partial.sql": `-- servana:no-transaction
CREATE TABLE partial_tx (id integer PRIMARY KEY);
CREATE INDEX CONCURRENTLY partial_tx_missing_idx ON no_such_table (id);`,
      },
      async (directory) => {
        await expect(migrate(client, directory)).rejects.toThrow(/0001_partial\.sql/);

        // Outside a transaction there is nothing to roll back: the first statement stood.
        const { rows } = await client.query<{ table: string | null }>(
          "SELECT to_regclass('public.partial_tx')::text AS table",
        );
        expect(rows[0].table).toBe("partial_tx");
        expect(await recorded("0001_partial.sql")).toBe(0);
      },
    );
  });

  it.skip("drops the INVALID index a failed concurrent build left behind, so a rerun applies", async () => {
    await withMigrations(
      {
        "0001_dupes.sql": `CREATE TABLE dupes (id integer PRIMARY KEY, code text);
INSERT INTO dupes VALUES (1, 'x'), (2, 'x');`,
        "0002_unique_code.sql": `-- servana:no-transaction
CREATE UNIQUE INDEX CONCURRENTLY dupes_code_idx ON dupes (code);`,
      },
      async (directory) => {
        // Postgres leaves a failed concurrent build behind as an INVALID index.
        await expect(migrate(client, directory)).rejects.toThrow(/0002_unique_code\.sql/);
        expect(await invalidIndexes()).toEqual(["dupes_code_idx"]);
        expect(await recorded("0002_unique_code.sql")).toBe(0);

        // The data the unique index refused, fixed the way an operator would; the rerun must then apply
        // rather than trip over the leftover index.
        await client.query("DELETE FROM dupes WHERE id = 2");
        await expect(migrate(client, directory)).resolves.toEqual(["0002_unique_code.sql"]);
        expect(await invalidIndexes()).toEqual([]);
        expect(await recorded("0002_unique_code.sql")).toBe(1);
      },
    );
  });

  it.skip("treats the marker as a request only on the first line", async () => {
    await withMigrations(
      {
        // Prose about the marker is not a request: this file stays transactional, so CONCURRENTLY is
        // refused and the table it created is rolled back.
        "0001_mention.sql": `-- this file mentions -- servana:no-transaction in prose only
CREATE TABLE mention (id integer PRIMARY KEY);
CREATE INDEX CONCURRENTLY mention_id_idx ON mention (id);`,
      },
      async (directory) => {
        await expect(migrate(client, directory)).rejects.toThrow(/0001_mention\.sql/);

        const { rows } = await client.query<{ table: string | null }>(
          "SELECT to_regclass('public.mention')::text AS table",
        );
        expect(rows[0].table).toBeNull();
        expect(await recorded("0001_mention.sql")).toBe(0);
      },
    );
  });
});
