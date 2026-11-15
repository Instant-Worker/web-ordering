import path from "node:path";
import { Kysely, PostgresDialect } from "kysely";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";

vi.mock("server-only", () => ({}));

const { consumeRate, rateAvailable, rateRule } = await import("@/server/limits");

describe("rate rules", () => {
  it("caps sign-ups per address per hour and AI calls per merchant per day", () => {
    expect(rateRule("signup_ip")).toEqual({ limit: 5, windowMs: 60 * 60 * 1000 });
    // Midtrans notifications are limited per payment; every merchant's come from Midtrans's few
    // addresses, so the per-address rule is only a much higher backstop.
    expect(rateRule("payment_notification_order")).toEqual({ limit: 30, windowMs: 60 * 1000 });
    expect(rateRule("payment_notification_ip")).toEqual({ limit: 6000, windowMs: 60 * 1000 });
    // The per-merchant AI and agent limits are Servana Admin settings (#1541); the rule carries the default.
    expect(rateRule("ai_merchant")).toEqual({ limit: 100, windowMs: 24 * 60 * 60 * 1000 });
    expect(rateRule("agent_merchant")).toEqual({ limit: 200, windowMs: 24 * 60 * 60 * 1000 });
  });

  it("counts buzzer changes per order as well as per address, and bounds a queue screen's polling (ORD2-13b)", () => {
    expect(rateRule("guest_buzzer_order")).toEqual({ limit: 12, windowMs: 10 * 60 * 1000 });
    expect(rateRule("payment_manual_check_order")).toEqual({ limit: 6, windowMs: 10 * 60 * 1000 });
    // One screen polling every 5 seconds asks 120 times in 10 minutes.
    expect(rateRule("queue_display_ip").limit).toBeGreaterThan(120 * 5);
    // Wrong or revoked tokens are held far below a working screen's polling (ADR-104).
    expect(rateRule("queue_display_bad_token")).toEqual({ limit: 60, windowMs: 10 * 60 * 1000 });
  });

  it("holds failed reset-link tries per address and a manager's new links per hour (KSR-12)", () => {
    expect(rateRule("password_reset_ip")).toEqual({ limit: 10, windowMs: 15 * 60 * 1000 });
    expect(rateRule("staff_reset_link")).toEqual({ limit: 10, windowMs: 60 * 60 * 1000 });
  });

  it("holds one unsubscribe link posted over and over, and keeps only a coarse flood stop per address (#562)", () => {
    expect(rateRule("unsubscribe_token")).toEqual({ limit: 30, windowMs: 10 * 60 * 1000 });
    expect(rateRule("unsubscribe_ip")).toEqual({ limit: 3000, windowMs: 10 * 60 * 1000 });
  });
});

// Runs only with a disposable database: TEST_DATABASE_URL=postgres://... npm test
const testDatabaseUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!testDatabaseUrl)("rate limits against PostgreSQL", () => {
  let db: Kysely<DB>;

  beforeAll(async () => {
    const client = new Client({ connectionString: testDatabaseUrl });
    await client.connect();
    await client.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
    await migrate(client, path.join(process.cwd(), "db/migrations"));
    await client.end();
    db = new Kysely<DB>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString: testDatabaseUrl }) }) });
  });

  afterAll(async () => {
    await db?.destroy();
  });

  it("allows up to the limit in the window, then refuses without recording", async () => {
    const rule = { limit: 3, windowMs: 60_000 };
    const now = new Date("2026-09-26T10:00:00Z");
    const results = [];
    for (let i = 0; i < 5; i++) results.push(await consumeRate(db, "signup_ip", "10.0.0.1", rule, now));
    expect(results).toEqual([true, true, true, false, false]);
    expect(await consumeRate(db, "signup_ip", "10.0.0.2", rule, now)).toBe(true);
    expect(await consumeRate(db, "signup_ip", "10.0.0.1", rule, new Date(now.getTime() + 61_000))).toBe(true);
    const rows = await db.selectFrom("rate_events").select("id").where("subject", "=", "10.0.0.1").execute();
    expect(rows).toHaveLength(4);
  });

  it("checks the budget without spending it, so only failed sign-ins count", async () => {
    const rule = { limit: 2, windowMs: 60_000 };
    const now = new Date("2026-09-26T11:00:00Z");
    for (let i = 0; i < 5; i++) expect(await rateAvailable(db, "login_ip", "10.0.0.9", rule, now)).toBe(true);
    await consumeRate(db, "login_ip", "10.0.0.9", rule, now);
    await consumeRate(db, "login_ip", "10.0.0.9", rule, now);
    expect(await rateAvailable(db, "login_ip", "10.0.0.9", rule, now)).toBe(false);
    expect(await rateAvailable(db, "login_ip", "10.0.0.9", rule, new Date(now.getTime() + 61_000))).toBe(true);
  });

  it("limits each unsubscribe token on its own with the real rule (review of #565)", async () => {
    const now = new Date("2026-10-21T03:00:00Z");
    const results = [];
    for (let i = 0; i < 31; i++) results.push(await consumeRate(db, "unsubscribe_token", "hash-a", rateRule("unsubscribe_token"), now));
    expect(results.filter(Boolean)).toHaveLength(30);
    expect(results[30]).toBe(false);
    expect(await consumeRate(db, "unsubscribe_token", "hash-b", rateRule("unsubscribe_token"), now)).toBe(true);
  });

  it("holds the limit under parallel requests", async () => {
    const rule = { limit: 4, windowMs: 60_000 };
    const results = await Promise.all(Array.from({ length: 12 }, () => consumeRate(db, "ai_merchant", "m-1", rule)));
    expect(results.filter(Boolean)).toHaveLength(4);
  });
});
