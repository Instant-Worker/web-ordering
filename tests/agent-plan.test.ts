import type { Kysely } from "kysely";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { DB } from "@/server/db/types";
import { freshDatabase, seedMerchant, testDatabaseUrl, type Menu } from "./crm-fixtures";

vi.mock("server-only", () => ({}));
let current: Kysely<DB>;
vi.mock("@/server/db/client", () => ({ getDb: () => current }));
const { agentEnabled, agentOverride } = await import("@/server/agent/access");
const { setPlatformStorePlan } = await import("@/server/platform/merchants");

/* The agent belongs to the Emas plan (ADR-120): a merchant has it when an active store is on Emas, or the environment names it. */
describe("agentOverride", () => {
  it("switches the agent on for named merchants only", () => {
    expect(agentOverride("nostro", {})).toBe(false);
    expect(agentOverride("nostro", { AGENT_MERCHANT_SLUGS: "a, nostro" })).toBe(true);
    expect(agentOverride("other", { AGENT_MERCHANT_SLUGS: "*" })).toBe(true);
  });
});

describe.skipIf(!testDatabaseUrl)("the agent switch against PostgreSQL", () => {
  let db: Kysely<DB>;
  let a: Menu;
  let b: Menu;
  const plan = (storeId: string, value: string) => db.updateTable("stores").set({ plan: value }).where("id", "=", storeId).execute();

  beforeAll(async () => {
    db = await freshDatabase();
    current = db;
    a = await seedMerchant(db, "pln-a");
    b = await seedMerchant(db, "pln-b");
  });
  afterAll(async () => {
    await db.destroy();
  });

  it("is off for a merchant whose stores are all on Silver, which is where every store starts", async () => {
    expect(await agentEnabled("pln-a", {})).toBe(false);
  });

  it("is on once an active store is on Emas, for that merchant only", async () => {
    await plan(a.storeIds[0], "emas");
    expect(await agentEnabled("pln-a", {})).toBe(true);
    expect(await agentEnabled("pln-b", {})).toBe(false);
  });

  it("is off again when the Emas store is switched off, and on with the environment list whatever the plan", async () => {
    await db.updateTable("stores").set({ is_active: false }).where("id", "=", a.storeIds[0]).execute();
    expect(await agentEnabled("pln-a", {})).toBe(false);
    expect(await agentEnabled("pln-b", { AGENT_MERCHANT_SLUGS: "pln-b" })).toBe(true);
    await db.updateTable("stores").set({ is_active: true }).where("id", "=", a.storeIds[0]).execute();
  });

  it("refuses a plan that does not exist and a store of another merchant", async () => {
    const admin = (await db.insertInto("users").values({ email: "plan-admin@example.com", full_name: "Admin", password_hash: "x" } as never).returning("id").executeTakeFirstOrThrow()).id;
    await expect(setPlatformStorePlan(db, admin, a.merchantId, a.storeIds[0], "platinum")).rejects.toThrow("Paket tidak dikenal.");
    await expect(setPlatformStorePlan(db, admin, a.merchantId, b.storeIds[0], "emas")).rejects.toThrow("Toko tidak ditemukan.");
    expect((await db.selectFrom("stores").select("plan").where("id", "=", b.storeIds[0]).executeTakeFirstOrThrow()).plan).toBe("silver");
  });
});
