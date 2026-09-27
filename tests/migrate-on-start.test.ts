import { describe, expect, it, vi } from "vitest";
import { MIGRATION_LOCK_KEY, migrateOnStart, migrateOnStartEnabled } from "@/server/db/migrate-on-start";

function fakeClient() {
  const calls: string[] = [];
  return {
    calls,
    client: {
      connect: vi.fn(async () => void calls.push("connect")),
      end: vi.fn(async () => void calls.push("end")),
      query: vi.fn(async (sql: string, params?: unknown[]) => {
        calls.push(`${sql} ${JSON.stringify(params ?? [])}`);
        return { rows: [] };
      }),
    },
  };
}

describe("migrateOnStart", () => {
  it("is on only when MIGRATE_ON_START is exactly true", () => {
    expect(migrateOnStartEnabled({ MIGRATE_ON_START: "true" })).toBe(true);
    expect(migrateOnStartEnabled({ MIGRATE_ON_START: "1" })).toBe(false);
    expect(migrateOnStartEnabled({})).toBe(false);
  });

  it("applies migrations while holding the advisory lock, then releases it", async () => {
    const { client, calls } = fakeClient();
    const apply = vi.fn(async () => {
      calls.push("apply");
      return ["0019_example.sql"];
    });
    await expect(migrateOnStart(client as never, "/migrations", apply)).resolves.toEqual(["0019_example.sql"]);
    expect(apply).toHaveBeenCalledWith(client, "/migrations");
    expect(calls).toEqual([
      "connect",
      `SELECT pg_advisory_lock($1) [${MIGRATION_LOCK_KEY}]`,
      "apply",
      `SELECT pg_advisory_unlock($1) [${MIGRATION_LOCK_KEY}]`,
      "end",
    ]);
  });

  it("releases the lock and the connection when a migration fails", async () => {
    const { client, calls } = fakeClient();
    const apply = vi.fn(async () => {
      throw new Error("Migration 0019_example.sql failed: boom");
    });
    await expect(migrateOnStart(client as never, "/migrations", apply)).rejects.toThrow("boom");
    expect(calls.slice(-2)).toEqual([`SELECT pg_advisory_unlock($1) [${MIGRATION_LOCK_KEY}]`, "end"]);
  });
});
