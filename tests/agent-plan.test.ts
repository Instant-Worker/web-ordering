import type { Kysely } from "kysely";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { DB } from "@/server/db/types";
import { freshDatabase, seedMerchant, testDatabaseUrl, type Menu } from "./crm-fixtures";

vi.mock("server-only", () => ({}));
let current: Kysely<DB>;
vi.mock("@/server/db/client", () => ({ getDb: () => current }));
const { agentEnabled, agentOverride } = await import("@/server/agent/access");
const { setPlatformStorePlan, setPlatformAgentSwitch } = await import("@/server/platform/merchants");
const { setStudioAgentSwitch } = await import("@/server/agent/studio-switch");
const { agentState } = await import("@/server/agent/access");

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

  it("needs both switches: either the platform or the merchant turning it off turns the agent off, and the reason says which", async () => {
    await db.updateTable("stores").set({ plan: "emas" }).where("id", "=", a.storeIds[0]).execute();
    const admin = (await db.insertInto("users").values({ email: "switch-admin@example.com", full_name: "Admin", password_hash: "x" } as never).returning("id").executeTakeFirstOrThrow()).id;
    expect(await agentState("pln-a", {})).toEqual({ enabled: true });

    await setStudioAgentSwitch(db, { merchantId: a.merchantId, membershipId: null }, false);
    expect(await agentState("pln-a", {})).toEqual({ enabled: false, reason: "store_off" });
    expect(await agentEnabled("pln-a", { AGENT_MERCHANT_SLUGS: "pln-a" })).toBe(false);

    await setPlatformAgentSwitch(db, admin, a.merchantId, false);
    expect(await agentState("pln-a", {})).toEqual({ enabled: false, reason: "admin_off" });

    await setStudioAgentSwitch(db, { merchantId: a.merchantId, membershipId: null }, true);
    expect(await agentEnabled("pln-a", {})).toBe(false);
    await setPlatformAgentSwitch(db, admin, a.merchantId, true);
    expect(await agentEnabled("pln-a", {})).toBe(true);
  });

  it("leaves the other merchant alone and writes the platform change to the audit log", async () => {
    const admin = (await db.insertInto("users").values({ email: "switch-admin-2@example.com", full_name: "Admin", password_hash: "x" } as never).returning("id").executeTakeFirstOrThrow()).id;
    await setPlatformAgentSwitch(db, admin, a.merchantId, false);
    expect(await agentEnabled("pln-b", { AGENT_MERCHANT_SLUGS: "pln-b" })).toBe(true);
    const log = await db.selectFrom("platform_audit_log").select(["action", "merchant_id"]).where("action", "=", "agent_admin_switched").where("merchant_id", "=", a.merchantId).execute();
    expect(log.length).toBeGreaterThanOrEqual(1);
    await setPlatformAgentSwitch(db, admin, a.merchantId, true);
  });
});
