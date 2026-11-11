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

/**
 * A file that starts with this marker runs outside a transaction, one statement at a time, so it can
 * build an index CONCURRENTLY (Postgres refuses that inside a transaction block). See ADR-031.
 */
const NO_TRANSACTION_MARKER = "-- servana:no-transaction";

export function runsWithoutTransaction(file: MigrationFile): boolean {
  return file.sql.trimStart().startsWith(NO_TRANSACTION_MARKER);
}

/**
 * Splits a file into statements. `pg` runs several statements of one simple query inside an implicit
 * transaction, which is exactly what a CONCURRENTLY build cannot have.
 */
export function splitStatements(sql: string): string[] {
  const statements: string[] = [];
  let start = 0;
  let i = 0;
  while (i < sql.length) {
    const char = sql[i];
    if (char === "-" && sql[i + 1] === "-") {
      const end = sql.indexOf("\n", i);
      i = end === -1 ? sql.length : end + 1;
    } else if (char === "/" && sql[i + 1] === "*") {
      let depth = 1;
      i += 2;
      while (i < sql.length && depth > 0) {
        if (sql[i] === "/" && sql[i + 1] === "*") {
          depth += 1;
          i += 2;
        } else if (sql[i] === "*" && sql[i + 1] === "/") {
          depth -= 1;
          i += 2;
        } else i += 1;
      }
    } else if (char === "'" || char === '"') {
      i++;
      while (i < sql.length) {
        if (sql[i] === char) {
          if (sql[i + 1] === char) i += 2;
          else break;
        } else i++;
      }
      i++;
    } else if (char === "$" && /^\$[A-Za-z_][A-Za-z0-9_]*\$|^\$\$/.test(sql.slice(i))) {
      const tag = sql.slice(i).match(/^\$[A-Za-z_][A-Za-z0-9_]*\$|^\$\$/)![0];
      const end = sql.indexOf(tag, i + tag.length);
      i = end === -1 ? sql.length : end + tag.length;
    } else if (char === ";") {
      statements.push(sql.slice(start, i));
      start = i + 1;
      i++;
    } else i++;
  }
  statements.push(sql.slice(start));
  return statements.map((statement) => statement.trim()).filter(Boolean);
}

/**
 * A failed CONCURRENTLY build leaves its index INVALID, and the rerun would then stop on "already
 * exists". Invalid indexes are never used by a query, so dropping them is safe; the names go into the
 * error so the failure says what it cleaned up.
 */
async function dropInvalidIndexes(client: Client): Promise<string[]> {
  const { rows } = await client.query<{ name: string }>(
    "SELECT indexrelid::regclass::text AS name FROM pg_index WHERE NOT indisvalid",
  );
  for (const { name } of rows) {
    await client.query(`DROP INDEX CONCURRENTLY IF EXISTS ${name}`);
  }
  return rows.map((row) => row.name);
}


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
    if (runsWithoutTransaction(file)) {
      await applyWithoutTransaction(client, file);
      continue;
    }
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

/**
 * Runs a `-- servana:no-transaction` file statement by statement with no transaction around it, and
 * records it only once every statement succeeded. A failure part-way leaves the earlier statements
 * applied, so such a file must be written to be safe to run again (IF NOT EXISTS).
 */
async function applyWithoutTransaction(client: Client, file: MigrationFile): Promise<void> {
  try {
    for (const statement of splitStatements(file.sql)) {
      await client.query(statement);
    }
    await client.query("INSERT INTO schema_migrations (name, checksum) VALUES ($1, $2)", [
      file.name,
      file.checksum,
    ]);
  } catch (error) {
    const dropped = await dropInvalidIndexes(client).catch(() => []);
    const note = dropped.length ? ` Dropped invalid index ${dropped.join(", ")}.` : "";
    throw new Error(`Migration ${file.name} failed: ${(error as Error).message}${note}`, { cause: error });
  }
}
