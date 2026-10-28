import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { AUTOMATION_SWITCHES, listAutomationSwitches, switchAutomation } from "@/server/crm/automation-switches";
import { identifyCustomer, markVerified } from "@/server/crm/customers";
import { crmDb, inTransaction, type CrmDb } from "@/server/crm/db";
import { AUTOMATION_TRIGGERS, onOrderApplied } from "@/server/crm/messaging";
import { STARTER_PRESETS } from "@/server/crm/starter";
import { automationStyleKey, findStyle, saveStyleText } from "@/server/crm/styles";
import { freshDatabase, seedMerchant, testDatabaseUrl, type Menu } from "./crm-fixtures";

vi.mock("server-only", () => ({}));

const NOW = new Date("2026-10-20T04:00:00Z");

describe("automatic message switches (#544 point 4, #549)", () => {
  it("has one switch per kind of automatic message, in the spec's five", () => {
    expect(AUTOMATION_SWITCHES.map((s) => s.trigger)).toEqual(AUTOMATION_TRIGGERS.map((t) => t.key));
  });

  it("makes the starter pack's three the same way the pack does", () => {
    for (const auto of STARTER_PRESETS.points.automations) {
      expect(AUTOMATION_SWITCHES.find((s) => s.trigger === auto.trigger)).toMatchObject({ name: auto.name, days: auto.days, cooldownDays: auto.cooldownDays });
    }
  });
});

describe.skipIf(!testDatabaseUrl)("automatic message switches against PostgreSQL", () => {
  let db: Kysely<DB>;
  let crm: CrmDb;
  let menu: Menu;
  const automations = (merchantId: string) =>
    crm.selectFrom("crm_automations").select(["trigger", "is_active"]).where("merchant_id", "=", merchantId).orderBy("created_at").execute();

  beforeAll(async () => {
    db = await freshDatabase();
    crm = crmDb(db);
    menu = await seedMerchant(db, "kedai-saklar");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  afterAll(async () => {
    await db?.destroy();
  });

  it("shows five switches, all off, for a merchant with no automatic message and no template", async () => {
    const switches = await listAutomationSwitches(crm, menu.merchantId);
    expect(switches.map((s) => [s.trigger, s.on])).toEqual(AUTOMATION_SWITCHES.map((s) => [s.trigger, false]));
    expect(switches.find((s) => s.trigger === "birthday")!.body).toBe(findStyle(automationStyleKey("birthday", "santai"))!.body);
    // Each switch says which senders it waits for; a merchant made after #540 starts on WhatsApp then email (ADR-084).
    expect(switches.every((s) => s.sendBy === "whatsapp_then_email" && s.canChooseChannel)).toBe(true);
  });

  it("leaves out Poin mau hangus and Naik level for a stamp card, unless one is on (#579 item 2)", async () => {
    const shop = await seedMerchant(db, "kedai-saklar-stempel");
    await crm.insertInto("crm_programs").values({ merchant_id: shop.merchantId, mode: "stamps" }).onConflict((oc) => oc.column("merchant_id").doUpdateSet({ mode: "stamps" })).execute();
    expect((await listAutomationSwitches(crm, shop.merchantId)).map((s) => s.trigger)).toEqual(["first_order", "birthday", "inactive"]);
    // One left on from points mode stays in the list, so the owner can switch it off.
    await switchAutomation(crm, shop.merchantId, "tier_upgraded", true);
    expect((await listAutomationSwitches(crm, shop.merchantId)).map((s) => s.trigger)).toEqual(["first_order", "birthday", "inactive", "tier_upgraded"]);
    await switchAutomation(crm, shop.merchantId, "tier_upgraded", false);
    expect((await listAutomationSwitches(crm, shop.merchantId)).map((s) => s.trigger)).not.toContain("tier_upgraded");
  });

  it("switches the birthday greeting on in one tap, and a second tap changes nothing", async () => {
    await switchAutomation(crm, menu.merchantId, "birthday", true);
    await switchAutomation(crm, menu.merchantId, "birthday", true);
    expect(await automations(menu.merchantId)).toEqual([{ trigger: "birthday", is_active: true }]);
    expect((await listAutomationSwitches(crm, menu.merchantId)).find((s) => s.trigger === "birthday")).toMatchObject({ on: true, name: "Ucapan ulang tahun" });

    await switchAutomation(crm, menu.merchantId, "birthday", false);
    await switchAutomation(crm, menu.merchantId, "birthday", true);
    // Switched back on, not made twice.
    expect(await automations(menu.merchantId)).toEqual([{ trigger: "birthday", is_active: true }]);
  });

  it("refuses a kind it does not know", async () => {
    await expect(switchAutomation(crm, menu.merchantId, "anniversary", true)).rejects.toThrow(/tidak dikenal/);
  });

  it("queues nothing while WhatsApp has no sender, and queues once one is set up", async () => {
    const shop = await seedMerchant(db, "kedai-tanpa-wa");
    await switchAutomation(crm, shop.merchantId, "first_order", true);
    const customer = (await identifyCustomer(crm, shop.merchantId, { phone: "0812-7000-0001", name: "Sari" }, NOW))!.customerId;
    // The first-order thank-you is an earning message: it goes only to a number proven at some point (#610).
    await markVerified(crm, shop.merchantId, customer, "phone", NOW, async () => true);
    const fire = () => inTransaction(crm, (trx) => onOrderApplied(trx, { merchantId: shop.merchantId, customerId: customer, firstOrder: true, upgradedToTierIds: [], now: NOW }));
    const messages = () => crm.selectFrom("crm_messages").select("status").where("merchant_id", "=", shop.merchantId).execute();

    vi.stubEnv("CRM_MESSAGE_SENDER", "off");
    expect(await fire()).toBe(0);
    expect(await messages()).toEqual([]);

    vi.unstubAllEnvs();
    expect(await fire()).toBe(1);
    expect(await messages()).toEqual([{ status: "queued" }]);
  });
  it("shows the text the guest gets: the current default, or the merchant's edit (#555)", async () => {
    const shop = await seedMerchant(db, "kedai-saklar-teks");
    const key = automationStyleKey("birthday", "santai");
    await switchAutomation(crm, shop.merchantId, "birthday", true);
    // A row nobody edited reads the current default, whatever words it was stored with.
    await crm.updateTable("crm_message_templates").set({ body: "Teks lama {{nama}}." }).where("merchant_id", "=", shop.merchantId).where("style_key", "=", key).execute();
    const shown = async () => (await listAutomationSwitches(crm, shop.merchantId)).find((s) => s.trigger === "birthday")!.body;
    expect(await shown()).toBe(findStyle(key)!.body);
    const mine = "Selamat ulang tahun, {{nama}}! Salam hangat dari {{cabang}}.";
    await saveStyleText(crm, shop.merchantId, { key, channel: "whatsapp", subject: null, body: mine }, { provider: "openwa" });
    expect(await shown()).toBe(mine);
  });
});
