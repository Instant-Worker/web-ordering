import type { Kysely } from "kysely";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { DB } from "@/server/db/types";
import { freshDatabase, seedMerchant, testDatabaseUrl, type Menu } from "./crm-fixtures";

vi.mock("server-only", () => ({}));
const { getKakServiChecks } = await import("@/server/robot/check");
const { saveWebSwitches } = await import("@/server/robot/settings");
const { saveStoreQuotas } = await import("@/server/robot/quota");

/** ROB-12: the setup list reads the merchant's own data row by row, and writes nothing. */
describe.skipIf(!testDatabaseUrl)("Kak Servi check list", () => {
  let db: Kysely<DB>;
  let a: Menu;
  let b: Menu;
  const rows = async (m: Menu, slug: string) => Object.fromEntries((await getKakServiChecks(db, m.merchantId, slug)).map((i) => [i.key, i]));

  beforeAll(async () => {
    db = await freshDatabase();
    a = await seedMerchant(db, "check-a");
    b = await seedMerchant(db, "check-b");
    await db.deleteFrom("store_channels").execute();
  });
  afterAll(async () => {
    await db?.destroy();
  });

  it("lists the five rows in order, each with a Studio link of the merchant's own", async () => {
    const items = await getKakServiChecks(db, a.merchantId, "check-a");
    expect(items.map((i) => i.key)).toEqual(["stores", "web", "callStaff", "number", "quota"]);
    for (const item of items) expect(item.href).toMatch(/^\/admin\/m\/check-a\//);
    expect(items.find((i) => i.key === "number")!.optional).toBe(true);
  });

  it("starts with the web switch off and says where to turn it on", async () => {
    const r = await rows(a, "check-a");
    expect(r.web.done).toBe(false);
    expect(r.web.href).toBe("/admin/m/check-a/kak-servi/web");
    expect(r.callStaff.done).toBe(false);
    expect(r.quota.done).toBe(true);
  });

  it("web is ready once a branch has the switch on; another merchant is not affected", async () => {
    await saveWebSwitches(db, a.merchantId, new Set([a.storeIds[0]]), new Set());
    expect((await rows(a, "check-a")).web.done).toBe(true);
    expect((await rows(b, "check-b")).web.done).toBe(false);
  });

  it("«Panggil staf» with the switch on but no table service names the branch and links to its Cara pesan", async () => {
    await saveWebSwitches(db, a.merchantId, new Set([a.storeIds[0]]), new Set([a.storeIds[0]]));
    const missing = (await rows(a, "check-a")).callStaff;
    expect(missing.done).toBe(false);
    expect(missing.href).toBe(`/admin/m/check-a/stores/${a.storeIds[0]}#channel`);
    await db.insertInto("store_channels").values({ store_id: a.storeIds[0], channel: "dine_in", is_enabled: true, guest_ordering: true, dine_in_mode: "table_qr", call_waiter_enabled: true }).execute();
    expect((await rows(a, "check-a")).callStaff.done).toBe(true);
    // A merchant who turned the button off has nothing missing.
    await db.updateTable("store_channels").set({ call_waiter_enabled: false }).where("store_id", "=", a.storeIds[0]).execute();
    expect((await rows(a, "check-a")).callStaff.done).toBe(false);
    await saveWebSwitches(db, a.merchantId, new Set([a.storeIds[0]]), new Set());
    expect((await rows(a, "check-a")).callStaff.done).toBe(true);
  });

  it("quota is not ready when the web pool is used up, and says so", async () => {
    await db.insertInto("robot_web_quota").values({ merchant_id: a.merchantId, period_start: new Date(), quota: 10, used: 10 }).execute();
    const q = (await rows(a, "check-a")).quota;
    expect(q.done).toBe(false);
    expect(q.detail).toContain("web");
    expect((await rows(b, "check-b")).quota.done).toBe(true);
  });

  it("quota is not ready when a switched-on branch hit its own cap", async () => {
    await db.deleteFrom("robot_web_quota").where("merchant_id", "=", a.merchantId).execute();
    await saveStoreQuotas(db, a.merchantId, new Map([[a.storeIds[0], 1]]), "web");
    await db.insertInto("robot_quota_store").values({ merchant_id: a.merchantId, store_id: a.storeIds[0], channel: "web", period_start: new Date(), used: 1 }).onConflict((oc) => oc.columns(["merchant_id", "store_id", "channel"]).doUpdateSet({ used: 1, period_start: new Date() })).execute();
    expect((await rows(a, "check-a")).quota.done).toBe(false);
  });

  it("reads only: nothing is written", async () => {
    const before = await db.selectFrom("robot_store_settings").selectAll().where("merchant_id", "=", b.merchantId).execute();
    await getKakServiChecks(db, b.merchantId, "check-b");
    expect(await db.selectFrom("robot_store_settings").selectAll().where("merchant_id", "=", b.merchantId).execute()).toEqual(before);
    expect(await db.selectFrom("robot_web_quota").select("merchant_id").where("merchant_id", "=", b.merchantId).execute()).toEqual([]);
  });
});
