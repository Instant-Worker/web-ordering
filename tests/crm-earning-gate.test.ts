import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { crmDb, inTransaction, type CrmDb } from "@/server/crm/db";
import { identifyCustomer, markVerified } from "@/server/crm/customers";
import { applyOrderSnapshot } from "@/server/crm/orders";
import { ACCOUNT_TRIGGERS } from "@/lib/crm/send-by";
import { EARNING_TRIGGERS, fire, hasProvenPhone, listAutomations, saveAutomation, saveTemplate, type AutomationTrigger } from "@/server/crm/messaging";
import { ALWAYS_ON_SALE, freshDatabase, orderSnapshot, seedMerchant, testDatabaseUrl, type Menu } from "./crm-fixtures";

vi.mock("server-only", () => ({}));

// The WhatsApp tied to earning goes only to a number proven at some point (ADR-077, QA M1 on #610).
// `fire` answers "unproven" and writes nothing, which no row or telemetry shows, so the gate is
// proven here in both directions, for each trigger, and against another merchant's proof.
const NOW = new Date("2026-10-20T04:00:00Z");
const EARNING: AutomationTrigger[] = ["first_order", "tier_upgraded", "points_expiring"];

describe("the earning gate's trigger list", () => {
  it("is exactly first order, level up and points expiring", () => {
    expect([...EARNING_TRIGGERS].sort()).toEqual([...EARNING].sort());
    // Pesan otomatis words these as account messages, not promos (PM CRM, 29 Oct).
    expect([...ACCOUNT_TRIGGERS].sort()).toEqual([...EARNING].sort());
  });
});

describe.skipIf(!testDatabaseUrl)("the earning WhatsApp gate against PostgreSQL", () => {
  let db: Kysely<DB>;
  let crm: CrmDb;
  let shop: Menu;
  let other: Menu;
  let phoneSeq = 0;
  const nextPhone = () => `0812900${String(phoneSeq++).padStart(5, "0")}`;
  const ids: Record<string, string> = {};

  const customer = async (menu: Menu, phone = nextPhone()) => (await identifyCustomer(crm, menu.merchantId, { phone, name: "Sari" }, NOW))!.customerId;
  const automationFor = async (menu: Menu, trigger: AutomationTrigger) => (await listAutomations(crm, menu.merchantId, true)).find((a) => a.id === ids[`${menu.merchantId}:${trigger}`])!;
  const run = (menu: Menu, trigger: AutomationTrigger, customerId: string, key: string) =>
    inTransaction(crm, async (trx) => fire(trx, menu.merchantId, await automationFor(menu, trigger), customerId, key, NOW));
  const messagesOf = (customerId: string) => crm.selectFrom("crm_messages").select("status").where("customer_id", "=", customerId).execute();

  beforeAll(async () => {
    db = await freshDatabase();
    crm = crmDb(db);
    shop = await seedMerchant(db, "kedai-gerbang");
    other = await seedMerchant(db, "kedai-lain");
    for (const menu of [shop, other]) {
      for (const trigger of [...EARNING, "birthday"] as AutomationTrigger[]) {
        const templateId = await saveTemplate(crm, menu.merchantId, null, { name: `T ${trigger}`, channel: "whatsapp", purpose: "transactional", subject: null, body: "Halo {{nama}}", providerTemplateName: null });
        ids[`${menu.merchantId}:${trigger}`] = await saveAutomation(crm, menu.merchantId, null, { name: `A ${trigger}`, trigger, days: trigger === "points_expiring" ? 14 : 0, templateId, voucherProgramId: null, cooldownDays: 0, isActive: true });
      }
    }
  });

  afterAll(async () => {
    await db?.destroy();
  });

  it.each(EARNING)("%s: a number never proven is skipped as unproven and writes nothing; once proven it queues", async (trigger) => {
    const id = await customer(shop);
    expect(await hasProvenPhone(crm, shop.merchantId, id)).toBe(false);
    expect(await run(shop, trigger, id, "k1")).toBe("unproven");
    expect(await messagesOf(id)).toEqual([]);
    await markVerified(crm, shop.merchantId, id, "phone", NOW, ALWAYS_ON_SALE);
    expect(await hasProvenPhone(crm, shop.merchantId, id)).toBe(true);
    expect(await run(shop, trigger, id, "k1")).toBe("queued");
    expect(await messagesOf(id)).toEqual([{ status: "queued" }]);
  });

  it("a message not about earning (the birthday greeting) is not gated", async () => {
    const id = await customer(shop);
    expect(await run(shop, "birthday", id, "b1")).toBe("queued");
  });

  it("an e-mail proof does not prove the phone", async () => {
    const id = (await identifyCustomer(crm, shop.merchantId, { phone: nextPhone(), email: "sari@example.com", name: "Sari" }, NOW))!.customerId;
    await markVerified(crm, shop.merchantId, id, "email", NOW, ALWAYS_ON_SALE);
    expect(await hasProvenPhone(crm, shop.merchantId, id)).toBe(false);
    expect(await run(shop, "first_order", id, "e1")).toBe("unproven");
  });

  it("does not leak across merchants: a proof at another merchant, or for another customer id, proves nothing here", async () => {
    const phone = nextPhone();
    const here = await customer(shop, phone);
    const there = await customer(other, phone);
    await markVerified(crm, other.merchantId, there, "phone", NOW, ALWAYS_ON_SALE);
    expect(await hasProvenPhone(crm, other.merchantId, there)).toBe(true);
    expect(await hasProvenPhone(crm, shop.merchantId, here)).toBe(false);
    // The proven customer's id under the wrong merchant.
    expect(await hasProvenPhone(crm, shop.merchantId, there)).toBe(false);
    expect(await run(shop, "first_order", here, "x1")).toBe("unproven");
  });

  it("the relay marks a proven snapshot's number verified even when the snapshot carries the number as typed (0813... for +62813...)", async () => {
    const phone = nextPhone();
    const proven = await applyOrderSnapshot(crm, orderSnapshot(shop, { phone, identifiedBy: "phone_otp", lines: [{ dish: "Kopi Susu" }], at: NOW }), NOW, { rewardOnSale: ALWAYS_ON_SALE });
    expect(await hasProvenPhone(crm, shop.merchantId, proven.customerId!)).toBe(true);
    const typed = await applyOrderSnapshot(crm, orderSnapshot(shop, { phone: nextPhone(), lines: [{ dish: "Kopi Susu" }], at: NOW }), NOW, { rewardOnSale: ALWAYS_ON_SALE });
    expect(await hasProvenPhone(crm, shop.merchantId, typed.customerId!)).toBe(false);
  });
});
