import path from "node:path";
import type { Client } from "pg";
import { migrate } from "./migrations";

/** One key for every Servana instance, so only one applies migrations at a time (ADR-031). */
export const MIGRATION_LOCK_KEY = 7_310_031;

export function migrateOnStartEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.MIGRATE_ON_START === "true";
}

/**
 * Applies pending migrations from db/migrations before the server takes traffic. A second instance
 * starting at the same time waits on the advisory lock, then finds nothing left to apply.
 */
export async function migrateOnStart(
  client: Pick<Client, "connect" | "query" | "end">,
  directory: string = path.join(process.cwd(), "db/migrations"),
  apply: typeof migrate = migrate,
): Promise<string[]> {
  await client.connect();
  try {
    await client.query("SELECT pg_advisory_lock($1)", [MIGRATION_LOCK_KEY]);
    try {
      return await apply(client as Client, directory);
    } finally {
      await client.query("SELECT pg_advisory_unlock($1)", [MIGRATION_LOCK_KEY]);
    }
  } finally {
    await client.end();
  }
}
