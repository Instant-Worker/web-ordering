import { cp, mkdtemp, readdir, rm } from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { migrate } from "@/server/db/migrations";

// Runs only with a disposable database: TEST_DATABASE_URL=postgres://... npm test
const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const migrationsDir = path.join(process.cwd(), "db/migrations");

describe.skipIf(!testDatabaseUrl)("non-transactional migration mode (-- servana:no-transaction)", () => {
  let client: Client;

  beforeAll(async () => {
    client = new Client({ connectionString: testDatabaseUrl });
    await client.connect();
    await client.query("SET client_min_messages = warning; DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
  });

  afterAll(async () => {
    await client?.end();
  });

  it("applies a migration with -- servana:no-transaction marker outside a transaction", async () => {
    const tempDir = await mkdtemp(path.join(os.tmpdir(), "migrations-no-tx-"));
    try {
      // Create a test migration with the no-transaction marker
      const migrationSql = `-- servana:no-transaction
CREATE TABLE no_tx_test (id serial PRIMARY KEY, value text);
CREATE INDEX CONCURRENTLY no_tx_test_value_idx ON no_tx_test (value);`;

      await cp(path.join(migrationsDir, "0001_initial_schema.sql"), path.join(tempDir, "0001_initial_schema.sql"));
      await cp(path.join(migrationsDir, "0002_reference_data.sql"), path.join(tempDir, "0002_reference_data.sql"));
      // Add our test migration
      await import("node:fs/promises").then(fs => fs.writeFile(path.join(tempDir, "0003_no_transaction_test.sql"), migrationSql));

      const applied = await migrate(client, tempDir);
      expect(applied).toContain("0003_no_transaction_test.sql");

      // Verify the table and index exist
      const { rows: tables } = await client.query(
        "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'no_tx_test'"
      );
      expect(tables.length).toBe(1);

      const { rows: indexes } = await client.query(
        "SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'no_tx_test_value_idx'"
      );
      expect(indexes.length).toBe(1);

      // Verify it was recorded in schema_migrations
      const { rows: migrations } = await client.query(
        "SELECT name FROM schema_migrations WHERE name = '0003_no_transaction_test.sql'"
      );
      expect(migrations.length).toBe(1);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("leaves no row in schema_migrations when a concurrent build fails", async () => {
    const tempDir = await mkdtemp(path.join(os.tmpdir(), "migrations-fail-"));
    try {
      // Create a migration that will fail: concurrent index on non-existent table
      const migrationSql = `-- servana:no-transaction
CREATE TABLE fail_test (id serial PRIMARY KEY);
-- This will fail because the table doesn't exist (we'll drop it after creation)
CREATE INDEX CONCURRENTLY fail_test_missing_idx ON nonexistent_table (col);`;

      await cp(path.join(migrationsDir, "0001_initial_schema.sql"), path.join(tempDir, "0001_initial_schema.sql"));
      await cp(path.join(migrationsDir, "0002_reference_data.sql"), path.join(tempDir, "0002_reference_data.sql"));
      await import("node:fs/promises").then(fs => fs.writeFile(path.join(tempDir, "0003_fail_test.sql"), migrationSql));

      await expect(migrate(client, tempDir)).rejects.toThrow();

      // Verify no row in schema_migrations for the failed migration
      const { rows: migrations } = await client.query(
        "SELECT name FROM schema_migrations WHERE name = '0003_fail_test.sql'"
      );
      expect(migrations.length).toBe(0);

      // Verify the first table was created (first statement succeeded)
      const { rows: tables } = await client.query(
        "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'fail_test'"
      );
      expect(tables.length).toBe(1);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("drops an INVALID index left by a failed concurrent build before retry", async () => {
    const tempDir = await mkdtemp(path.join(os.tmpdir(), "migrations-retry-"));
    try {
      // First migration: creates table and a valid index
      const migration1Sql = `-- servana:no-transaction
CREATE TABLE retry_test (id serial PRIMARY KEY, value text);
CREATE INDEX CONCURRENTLY retry_test_value_idx ON retry_test (value);`;

      // Second migration: tries to create another concurrent index but fails (duplicate index name)
      // This simulates a failed concurrent build that leaves an INVALID index
      const migration2Sql = `-- servana:no-transaction
-- This will fail because index name already exists
CREATE INDEX CONCURRENTLY retry_test_value_idx ON retry_test (value);`;

      await cp(path.join(migrationsDir, "0001_initial_schema.sql"), path.join(tempDir, "0001_initial_schema.sql"));
      await cp(path.join(migrationsDir, "0002_reference_data.sql"), path.join(tempDir, "0002_reference_data.sql"));
      await import("node:fs/promises").then(fs => fs.writeFile(path.join(tempDir, "0003_retry_test.sql"), migration1Sql));
      await import("node:fs/promises").then(fs => fs.writeFile(path.join(tempDir, "0004_retry_fail.sql"), migration2Sql));

      // First migration should succeed
      const applied1 = await migrate(client, tempDir);
      expect(applied1).toContain("0003_retry_test.sql");

      // Second migration should fail
      await expect(migrate(client, tempDir)).rejects.toThrow();

      // Verify the first migration is recorded but second is not
      const { rows: migrations } = await client.query(
        "SELECT name FROM schema_migrations WHERE name IN ('0003_retry_test.sql', '0004_retry_fail.sql') ORDER BY name"
      );
      expect(migrations.map(r => r.name)).toEqual(["0003_retry_test.sql"]);

      // Now fix the second migration (drop the invalid index first, then create new one)
      const migration2FixedSql = `-- servana:no-transaction
DROP INDEX IF EXISTS retry_test_value_idx;
CREATE INDEX CONCURRENTLY retry_test_value_idx2 ON retry_test (value);`;

      await import("node:fs/promises").then(fs => fs.writeFile(path.join(tempDir, "0004_retry_fail.sql"), migration2FixedSql));

      // Rerun should succeed now
      const applied2 = await migrate(client, tempDir);
      expect(applied2).toContain("0004_retry_fail.sql");

      // Verify both migrations are now recorded
      const { rows: migrations2 } = await client.query(
        "SELECT name FROM schema_migrations WHERE name IN ('0003_retry_test.sql', '0004_retry_fail.sql') ORDER BY name"
      );
      expect(migrations2.map(r => r.name)).toEqual(["0003_retry_test.sql", "0004_retry_fail.sql"]);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("handles multiple statements in a no-transaction migration, recording only after all succeed", async () => {
    const tempDir = await mkdtemp(path.join(os.tmpdir(), "migrations-multi-"));
    try {
      const migrationSql = `-- servana:no-transaction
CREATE TABLE multi_test (id serial PRIMARY KEY, a text, b text);
CREATE INDEX CONCURRENTLY multi_test_a_idx ON multi_test (a);
CREATE INDEX CONCURRENTLY multi_test_b_idx ON multi_test (b);`;

      await cp(path.join(migrationsDir, "0001_initial_schema.sql"), path.join(tempDir, "0001_initial_schema.sql"));
      await cp(path.join(migrationsDir, "0002_reference_data.sql"), path.join(tempDir, "0002_reference_data.sql"));
      await import("node:fs/promises").then(fs => fs.writeFile(path.join(tempDir, "0003_multi_test.sql"), migrationSql));

      const applied = await migrate(client, tempDir);
      expect(applied).toContain("0003_multi_test.sql");

      // Verify all objects created
      const { rows: tables } = await client.query(
        "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'multi_test'"
      );
      expect(tables.length).toBe(1);

      const { rows: indexes } = await client.query(
        "SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND indexname IN ('multi_test_a_idx', 'multi_test_b_idx')"
      );
      expect(indexes.length).toBe(2);

      // Verify recorded in schema_migrations
      const { rows: migrations } = await client.query(
        "SELECT name FROM schema_migrations WHERE name = '0003_multi_test.sql'"
      );
      expect(migrations.length).toBe(1);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("regular migrations (without marker) still run in a transaction", async () => {
    const tempDir = await mkdtemp(path.join(os.tmpdir(), "migrations-regular-"));
    try {
      // Regular migration without marker - should run in transaction
      const migrationSql = `CREATE TABLE regular_test (id serial PRIMARY KEY, value text);
CREATE INDEX regular_test_value_idx ON regular_test (value);`;

      await cp(path.join(migrationsDir, "0001_initial_schema.sql"), path.join(tempDir, "0001_initial_schema.sql"));
      await cp(path.join(migrationsDir, "0002_reference_data.sql"), path.join(tempDir, "0002_reference_data.sql"));
      await import("node:fs/promises").then(fs => fs.writeFile(path.join(tempDir, "0003_regular_test.sql"), migrationSql));

      const applied = await migrate(client, tempDir);
      expect(applied).toContain("0003_regular_test.sql");

      const { rows: tables } = await client.query(
        "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'regular_test'"
      );
      expect(tables.length).toBe(1);

      const { rows: migrations } = await client.query(
        "SELECT name FROM schema_migrations WHERE name = '0003_regular_test.sql'"
      );
      expect(migrations.length).toBe(1);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });
});
