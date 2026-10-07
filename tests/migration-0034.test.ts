import { cp, mkdtemp, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Kysely, PostgresDialect } from "kysely";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";

vi.mock("server-only", () => ({}));
const { loadPromotionRules } = await import("@/server/promotions/runtime");
const { isLive } = await import("@/server/promotions/engine");
const { promotionStatus } = await import("@/server/promotions/admin");
const { localClock } = await import("@/server/stores/hours");

// Runs only with a disposable database: TEST_DATABASE_URL=postgres://... npm test
const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const migrationsDir = path.join(process.cwd(), "db/migrations");

/** Migration 0034 on promotions rows written before it (ADR-044): their period and switch survive. */
describe.skipIf(!testDatabaseUrl)("migration 0034 on existing promotions", () => {
  let client: Client;
  let db: Kysely<DB>;
  const ids = { jakarta: "", bali: "", none: "", wib: "", wita: "", off: "", free: "", fallback: "", voucher: "" };
  const one = async <T>(text: string, values: unknown[] = []) => (await client.query(text, values)).rows[0] as T;

  beforeAll(async () => {
    client = new Client({ connectionString: testDatabaseUrl });
    await client.connect();
    await client.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
    const before = await mkdtemp(path.join(os.tmpdir(), "migrations-"));
    try {
      for (const name of await readdir(migrationsDir)) {
        if (name.endsWith(".sql") && name < "0034") await cp(path.join(migrationsDir, name), path.join(before, name));
      }
      await migrate(client, before);
    } finally {
      await rm(before, { recursive: true, force: true });
    }

    const merchant = async (slug: string) => (await one<{ id: string }>("INSERT INTO merchants (name, slug) VALUES ($1, $1) RETURNING id", [slug])).id;
    ids.jakarta = await merchant("jakarta");
    ids.bali = await merchant("bali");
    ids.none = await merchant("tanpa-toko");
    await client.query("INSERT INTO stores (merchant_id, code, name) VALUES ($1, 'TBT', 'Tebet')", [ids.jakarta]);
    // Bali's first store is in WITA; a later one in WIB does not decide.
    await client.query("INSERT INTO stores (merchant_id, code, name, timezone, created_at) VALUES ($1, 'DPS', 'Denpasar', 'Asia/Makassar', '2026-01-01')", [ids.bali]);
    await client.query("INSERT INTO stores (merchant_id, code, name, timezone, created_at) VALUES ($1, 'JKT', 'Jakarta', 'Asia/Jakarta', '2026-02-01')", [ids.bali]);

    const promo = async (merchantId: string, name: string, extra: string, startsAt: string, endsAt: string, active = true, type = "percent", code: string | null = null) =>
      (
        await one<{ id: string }>(
          `INSERT INTO promotions (merchant_id, name, type, value, starts_at, ends_at, is_active, code ${extra ? ", channels" : ""})
           VALUES ($1, $2, $3, 10, $4, $5, $6, $7 ${extra ? ", $8" : ""}) RETURNING id`,
          extra ? [merchantId, name, type, startsAt, endsAt, active, code, [extra]] : [merchantId, name, type, startsAt, endsAt, active, code],
        )
      ).id;
    // October in Jakarta: 1 Oct 00:00 WIB to 1 Nov 00:00 WIB (an end at midnight is exclusive).
    ids.wib = await promo(ids.jakarta, "Oktober", "takeaway", "2026-09-30T17:00:00Z", "2026-10-31T17:00:00Z");
    // The same instants in Bali are 1 Oct 01:00 WITA to 1 Nov 01:00 WITA: the 1 Nov morning counts.
    ids.wita = await promo(ids.bali, "Oktober Bali", "", "2026-09-30T17:00:00Z", "2026-10-31T17:00:00Z");
    ids.off = await promo(ids.jakarta, "Mati", "", "2026-10-01T03:00:00Z", "2026-10-02T03:00:00Z", false);
    ids.free = await promo(ids.jakarta, "Gratis", "", "2026-10-01T03:00:00Z", "2026-10-02T03:00:00Z", true, "free_item");
    ids.fallback = await promo(ids.none, "Tanpa toko", "", "2026-10-05T18:00:00Z", "2026-10-06T18:00:00Z");
    ids.voucher = await promo(ids.jakarta, "Kode", "", "2026-09-30T17:00:00Z", "2026-10-31T17:00:00Z", true, "amount", "HEMAT10");

    await migrate(client, migrationsDir);
    db = new Kysely<DB>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString: testDatabaseUrl }) }) });
  });

  afterAll(async () => {
    await client?.end();
    await db?.destroy();
  });

  const row = (id: string) =>
    one<{ starts_on: string; ends_on: string; kind: string; is_active: boolean; channels: string[] | null }>(
      "SELECT to_char(starts_on, 'YYYY-MM-DD') AS starts_on, to_char(ends_on, 'YYYY-MM-DD') AS ends_on, kind, is_active, channels FROM promotions WHERE id = $1",
      [id],
    );

  it("turns the instants into the local dates of the merchant's first store", async () => {
    expect(await row(ids.wib)).toEqual({ starts_on: "2026-10-01", ends_on: "2026-10-31", kind: "bill_discount", is_active: true, channels: ["takeaway"] });
    expect(await row(ids.wita)).toMatchObject({ starts_on: "2026-10-01", ends_on: "2026-11-01" });
    // No store: Asia/Jakarta. 6 Oct 01:00 WIB to 7 Oct 01:00 WIB.
    expect(await row(ids.fallback)).toMatchObject({ starts_on: "2026-10-06", ends_on: "2026-10-07" });
  });

  it("keeps whether each row was switched on, and a free_item row's kind", async () => {
    expect(await row(ids.off)).toMatchObject({ is_active: false, starts_on: "2026-10-01", ends_on: "2026-10-02" });
    expect(await row(ids.free)).toMatchObject({ kind: "free_item", is_active: true });
  });

  it("runs a migrated promo on its old dates, and never a code-only one on its own", async () => {
    const rules = await loadPromotionRules(db, ids.jakarta, { activeOnly: true });
    const october = rules.find((r) => r.id === ids.wib)!;
    const at = (iso: string) => ({ storeId: "s", channel: "takeaway", clock: localClock(new Date(iso), "Asia/Jakarta") });
    expect(isLive(october, at("2026-10-31T16:59:00Z"))).toBe(true);
    expect(isLive(october, at("2026-10-31T17:00:00Z"))).toBe(false);
    expect(isLive(october, at("2026-09-30T16:59:00Z"))).toBe(false);

    const voucher = rules.find((r) => r.id === ids.voucher)!;
    expect(voucher).toMatchObject({ isActive: true, voucherCode: "HEMAT10" });
    expect(isLive(voucher, at("2026-10-10T05:00:00Z"))).toBe(false);
    expect(promotionStatus(voucher, ["2026-10-10"])).toBe("needs_code");
  });
});
