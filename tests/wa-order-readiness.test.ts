import type { Kysely } from "kysely";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { DB } from "@/server/db/types";
import { freshDatabase, seedMerchant, testDatabaseUrl, type Menu } from "./crm-fixtures";

vi.mock("server-only", () => ({}));
const { getReadiness } = await import("@/server/order/wa/readiness");

/** R-WA-18: the checklist is counted from the merchant's own data, item by item. */
describe.skipIf(!testDatabaseUrl)("order WhatsApp readiness list", () => {
  let db: Kysely<DB>;
  let a: Menu;
  let b: Menu;
  const state = async (m: Menu, slug: string) => Object.fromEntries((await getReadiness(db, m.merchantId, slug, process.env)).map((i) => [i.key, i.done]));

  beforeAll(async () => {
    db = await freshDatabase();
    a = await seedMerchant(db, "wa-ready-a");
    b = await seedMerchant(db, "wa-ready-b");
    await db.deleteFrom("store_channels").execute();
    await db.deleteFrom("merchant_payment_methods").execute();
  });
  afterAll(async () => {
    await db?.destroy();
  });

  it("lists the four items of R-WA-18 in order, each with a place in Studio to fix it", async () => {
    const items = await getReadiness(db, a.merchantId, "wa-ready-a", process.env);
    expect(items.find((i) => i.key === "number")!.href).toBe("/admin/m/wa-ready-a/kak-servi#wa-settings");
    expect(items.map((i) => i.key)).toEqual(["number", "payment", "stores", "menu"]);
    for (const item of items) expect(item.href).toMatch(/^\/admin\/m\/wa-ready-a\//);
  });

  it("menu is done once an active dish sits in a category, and an inactive one does not count", async () => {
    expect((await state(a, "wa-ready-a")).menu).toBe(true);
    await db.updateTable("dishes").set({ is_active: false }).where("merchant_id", "=", a.merchantId).execute();
    expect((await state(a, "wa-ready-a")).menu).toBe(false);
    await db.updateTable("dishes").set({ is_active: true }).where("merchant_id", "=", a.merchantId).execute();
    expect((await state(a, "wa-ready-a")).menu).toBe(true);
  });

  it("payment is done once a method is on", async () => {
    expect((await state(a, "wa-ready-a")).payment).toBe(false);
    const code = (await db.selectFrom("payment_methods").select("code").where("is_active", "=", true).executeTakeFirstOrThrow()).code;
    await db.insertInto("merchant_payment_methods").values({ merchant_id: a.merchantId, payment_method_code: code, is_enabled: false }).execute();
    expect((await state(a, "wa-ready-a")).payment).toBe(false);
    await db.updateTable("merchant_payment_methods").set({ is_enabled: true }).where("merchant_id", "=", a.merchantId).execute();
    expect((await state(a, "wa-ready-a")).payment).toBe(true);
  });

  it("stores is done only for an active store with a code and a channel guests can use", async () => {
    expect((await state(a, "wa-ready-a")).stores).toBe(false);
    await db.insertInto("store_channels").values({ store_id: a.storeIds[0], channel: "takeaway", is_enabled: true, guest_ordering: false }).execute();
    expect((await state(a, "wa-ready-a")).stores).toBe(false); // cashier-only
    await db.updateTable("store_channels").set({ guest_ordering: true }).where("store_id", "=", a.storeIds[0]).execute();
    expect((await state(a, "wa-ready-a")).stores).toBe(true);
    await db.updateTable("stores").set({ is_active: false }).where("id", "=", a.storeIds[0]).execute();
    expect((await state(a, "wa-ready-a")).stores).toBe(false);
  });

  it("stores: dine in at a table-QR store alone is not done, counter dine in is", async () => {
    await db.updateTable("stores").set({ is_active: true }).where("id", "=", a.storeIds[0]).execute();
    await db.deleteFrom("store_channels").where("store_id", "=", a.storeIds[0]).execute();
    await db.insertInto("store_channels").values({ store_id: a.storeIds[0], channel: "dine_in", is_enabled: true, dine_in_mode: "table_qr" }).execute();
    expect((await state(a, "wa-ready-a")).stores).toBe(false);
    await db.updateTable("store_channels").set({ dine_in_mode: "counter" }).where("store_id", "=", a.storeIds[0]).execute();
    expect((await state(a, "wa-ready-a")).stores).toBe(true);
  });

  it("number is done only with a prefix, the order switch on and a connected Servana number", async () => {
    const detail = async () => (await getReadiness(db, a.merchantId, "wa-ready-a", process.env)).find((i) => i.key === "number")!;
    expect((await detail()).done).toBe(false);
    await db.insertInto("wa_order_settings").values({ merchant_id: a.merchantId, enabled: false, code_prefix: "RDYA" }).execute();
    expect((await detail()).done).toBe(false); // no shared number yet
    await db.insertInto("whatsapp_channels").values({ session_id: "ready-shared", state: "connected", phone: "+6287897747283" }).execute();
    // The switch is off: not ready, and the sentence says which switch.
    expect(await detail()).toMatchObject({ done: false, detail: expect.stringContaining("Saklar order WhatsApp belum menyala") });
    await db.updateTable("wa_order_settings").set({ enabled: true }).where("merchant_id", "=", a.merchantId).execute();
    expect((await detail()).done).toBe(true);
  });

  it("number: the merchant's own active number counts first; a number that is not active falls back to Servana's path", async () => {
    const c = await seedMerchant(db, "wa-ready-c");
    const num = async () => (await getReadiness(db, c.merchantId, "wa-ready-c", process.env)).find((i) => i.key === "number")!;
    await db.insertInto("merchant_wa_numbers").values({ merchant_id: c.merchantId, mode: "own", status: "awaiting_scan", phone: "+6283300000001" }).execute();
    await db.insertInto("wa_order_settings").values({ merchant_id: c.merchantId, enabled: true }).execute();
    // No prefix, own number not active: not ready.
    expect((await num()).done).toBe(false);
    await db.updateTable("merchant_wa_numbers").set({ status: "active" }).where("merchant_id", "=", c.merchantId).execute();
    await db.insertInto("whatsapp_channels").values({ merchant_id: c.merchantId, session_id: "ready-own-c", state: "connected" }).execute();
    expect(await num()).toMatchObject({ done: true, detail: expect.stringContaining("nomor toko Anda") });
    await db.updateTable("wa_order_settings").set({ enabled: false }).where("merchant_id", "=", c.merchantId).execute();
    expect((await num()).done).toBe(false);
    // Another merchant's active number does not make this one ready.
    await db.updateTable("wa_order_settings").set({ enabled: true }).where("merchant_id", "=", c.merchantId).execute();
    await db.updateTable("merchant_wa_numbers").set({ status: "disconnected" }).where("merchant_id", "=", c.merchantId).execute();
    expect((await num()).done).toBe(false);
    expect((await state(b, "wa-ready-b")).number).toBe(false);
  });

  it("number: active on paper but with no live channel does not count; the prefix and Servana's number are the fallback", async () => {
    const e = await seedMerchant(db, "wa-ready-e");
    const num = async () => (await getReadiness(db, e.merchantId, "wa-ready-e", process.env)).find((i) => i.key === "number")!;
    await db.insertInto("merchant_wa_numbers").values({ merchant_id: e.merchantId, mode: "own", status: "active", phone: "+6283400000001" }).execute();
    await db.insertInto("wa_order_settings").values({ merchant_id: e.merchantId, enabled: true }).execute();
    // Active, no channel, no prefix: not ready.
    expect((await num()).done).toBe(false);
    // Active with a connected channel: ready without a prefix.
    const ch = await db.insertInto("whatsapp_channels").values({ merchant_id: e.merchantId, session_id: "ready-own-e", state: "disconnected" }).returning("id").executeTakeFirstOrThrow();
    expect((await num()).done).toBe(false); // channel down
    await db.updateTable("whatsapp_channels").set({ state: "connected" }).where("id", "=", ch.id).execute();
    expect((await num()).done).toBe(true);
    // Channel down again but the prefix is set and Servana's number is connected: the fallback makes it ready.
    await db.updateTable("whatsapp_channels").set({ state: "disconnected" }).where("id", "=", ch.id).execute();
    await db.updateTable("wa_order_settings").set({ code_prefix: "RDYE" }).where("merchant_id", "=", e.merchantId).execute();
    expect((await num()).done).toBe(true);
  });

  it("payment: a method the catalog has turned off does not count", async () => {
    const f = await seedMerchant(db, "wa-ready-f");
    const code = (await db.selectFrom("payment_methods").select("code").where("is_active", "=", true).executeTakeFirstOrThrow()).code;
    await db.insertInto("merchant_payment_methods").values({ merchant_id: f.merchantId, payment_method_code: code, is_enabled: true }).execute();
    expect((await state(f, "wa-ready-f")).payment).toBe(true);
    await db.updateTable("payment_methods").set({ is_active: false }).where("code", "=", code).execute();
    expect((await state(f, "wa-ready-f")).payment).toBe(false);
    await db.updateTable("payment_methods").set({ is_active: true }).where("code", "=", code).execute();
  });

  it("menu: a merchant whose only dishes are open-price has no orderable menu", async () => {
    const g = await seedMerchant(db, "wa-ready-g");
    expect((await state(g, "wa-ready-g")).menu).toBe(true);
    await db.updateTable("dishes").set({ is_open_price: true, open_price_min: 1000, open_price_max: 100000 }).where("merchant_id", "=", g.merchantId).where("kind", "=", "item").execute();
    expect((await state(g, "wa-ready-g")).menu).toBe(false);
  });

  it("another merchant's data never counts for this one", async () => {
    // b has its own dishes and stores, but nothing it set up shows in a's list, and a's setup is not b's.
    const s = await state(b, "wa-ready-b");
    expect(s).toMatchObject({ payment: false, stores: false, number: false, menu: true });
  });

  it("number: with OpenWA set up and no phone on the shared row, WHATSAPP_SENDER_NUMBER is the Servana number (#1158)", async () => {
    const d = await seedMerchant(db, "wa-ready-d");
    await db.insertInto("wa_order_settings").values({ merchant_id: d.merchantId, enabled: true, code_prefix: "RDYD" }).execute();
    await db.deleteFrom("whatsapp_channels").where("merchant_id", "is", null).execute();
    const num = async () => (await getReadiness(db, d.merchantId, "wa-ready-d", process.env)).find((i) => i.key === "number")!;
    vi.stubEnv("WHATSAPP_SENDER_NUMBER", "+6287897747283");
    try {
      expect((await num()).done).toBe(false); // OpenWA not configured: nothing is claimed
      vi.stubEnv("OPENWA_BASE_URL", "http://openwa:2785");
      vi.stubEnv("OPENWA_API_KEY", "k");
      vi.stubEnv("OPENWA_SESSION_ID", "servana");
      expect((await num()).done).toBe(true); // no row yet, no phone on it
      await db.insertInto("whatsapp_channels").values({ session_id: "servana", state: "disconnected" }).execute();
      expect((await num()).done).toBe(false); // the row says the session is down
      await db.updateTable("whatsapp_channels").set({ state: "connected" }).where("session_id", "=", "servana").execute();
      expect((await num()).done).toBe(true); // row without a phone
    } finally {
      vi.unstubAllEnvs();
      await db.deleteFrom("whatsapp_channels").where("session_id", "=", "servana").execute();
    }
  });
});
