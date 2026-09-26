import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import type { Client } from "pg";

export interface MigrationFile {
  name: string;
  sql: string;
  checksum: string;
}

export interface AppliedMigration {
  name: string;
  checksum: string;
}

const MIGRATION_NAME = /^\d{4}_[a-z0-9_]+\.sql$/;

export function checksumOf(sql: string): string {
  return createHash("sha256").update(sql).digest("hex");
}

export async function readMigrations(directory: string): Promise<MigrationFile[]> {
  const entries = (await readdir(directory)).filter((entry) => entry.endsWith(".sql")).sort();

  return Promise.all(
    entries.map(async (name) => {
      if (!MIGRATION_NAME.test(name)) {
        throw new Error(`Migration file name must look like 0001_name.sql: ${name}`);
      }
      const sql = await readFile(path.join(directory, name), "utf8");
      return { name, sql, checksum: checksumOf(sql) };
    }),
  );
}

/**
 * Returns the migrations still to apply. Refuses to continue when an applied migration was
 * edited or removed, because the database would no longer match the files.
 */
export function pendingMigrations(files: MigrationFile[], applied: AppliedMigration[]): MigrationFile[] {
  const byName = new Map(files.map((file) => [file.name, file]));

  for (const row of applied) {
    const file = byName.get(row.name);
    if (!file) {
      throw new Error(`Applied migration ${row.name} is missing from db/migrations.`);
    }
    if (file.checksum !== row.checksum) {
      throw new Error(`Applied migration ${row.name} was edited. Add a new migration instead.`);
    }
  }

  const appliedNames = new Set(applied.map((row) => row.name));
  return files.filter((file) => !appliedNames.has(file.name));
}

export async function migrate(client: Client, directory: string): Promise<string[]> {
  await client.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      name       text PRIMARY KEY,
      checksum   text NOT NULL,
      applied_at timestamptz NOT NULL DEFAULT now()
    )`);

  const files = await readMigrations(directory);
  const { rows } = await client.query<AppliedMigration>(
    "SELECT name, checksum FROM schema_migrations ORDER BY name",
  );
  const pending = pendingMigrations(files, rows);

  for (const file of pending) {
    await client.query("BEGIN");
    try {
      await client.query(file.sql);
      await client.query("INSERT INTO schema_migrations (name, checksum) VALUES ($1, $2)", [
        file.name,
        file.checksum,
      ]);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw new Error(`Migration ${file.name} failed: ${(error as Error).message}`, { cause: error });
    }
  }

  return pending.map((file) => file.name);
}
