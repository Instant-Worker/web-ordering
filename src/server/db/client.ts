import "server-only";
import { Kysely, PostgresDialect } from "kysely";
import { Pool } from "pg";
import type { DB } from "./types";

let db: Kysely<DB> | undefined;

/** Server-only database handle. Every merchant-owned query must filter by merchant_id. */
export function getDb(): Kysely<DB> {
  if (!db) {
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) {
      throw new Error("DATABASE_URL is not set.");
    }
    db = new Kysely<DB>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString }) }) });
  }
  return db;
}
