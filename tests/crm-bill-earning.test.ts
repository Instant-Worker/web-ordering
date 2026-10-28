import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import type { OrderSnapshot } from "@/server/crm/contracts";
import { crmDb, type CrmDb } from "@/server/crm/db";
import { identifyCustomer } from "@/server/crm/customers";
import { saveAutomation, saveTemplate } from "@/server/crm/messaging";
import { applyOrderSnapshot } from "@/server/crm/orders";
import { listTiers, PROGRAM_DEFAULTS, saveProgram, saveTiers } from "@/server/crm/program";
import { ALWAYS_ON_SALE, freshDatabase, ledgerViolations, orderSnapshot, seedMerchant, testDatabaseUrl, type Menu } from "./crm-fixtures";

vi.mock("server-only", () => ({}));

/*
 * A table bill earns once (#611, PM CRM rules 1, 3 and 6; ADR-081): the bill's orders of one customer
 * earn on their summed spend, one stamp per payment, whatever order the relay applies the rounds in,
 * and a refund moves or takes back that one earning, never below zero.
 */

const T0 = new Date("2026-10-28T05:00:00Z");
const at = (minutes: number) => new Date(T0.getTime() + minutes * 60_000);

describe.skipIf(!testDatabaseUrl)("table bill earns once per payment (#611)", () => {
  let db: Kysely<DB>;
  let crm: CrmDb;
  let phoneNo = 0;
  const nextPhone = () => `08127770${String(++phoneNo).padStart(4, "0")}`;

  beforeAll(async () => {
    db = await freshDatabase();
    crm = crmDb(db);
  });
  afterAll(async () => {
    await db?.destroy();
  });

  const apply = (snapshot: OrderSnapshot, when: Date) => applyOrderSnapshot(crm, snapshot, when, { rewardOnSale: ALWAYS_ON_SALE });
  const balance = async (menu: Menu, phone: string) => {
    const id = (await identifyCustomer(crm, menu.merchantId, { phone }, T0))!.customerId;
    return Number((await crm.selectFrom("crm_customers").select("points_balance").where("id", "=", id).executeTakeFirstOrThrow()).points_balance);
  };
  /** One round of a bill: one Es Teh Lemon (Rp20.000) or the given lines. */
  const round = (menu: Menu, billId: string | null, phone: string, minute: number, lines = [{ dish: "Es Teh Lemon", qty: 1 }], identifiedBy?: "phone_otp") => ({
    ...orderSnapshot(menu, { phone, lines, at: at(minute), identifiedBy }),
    billId,
  });
  /** A proven number: an earning message goes only to one (#610). */
  const proven = (menu: Menu, billId: string, phone: string, minute: number) => round(menu, billId, phone, minute, undefined, "phone_otp");

  it("B1 points: three rounds of Rp20.000 at Rp15.000 a point earn 4 on the bill, not 1 per round", async () => {
    const menu = await seedMerchant(db, "bill-poin");
    await saveProgram(crm, menu.merchantId, { ...PROGRAM_DEFAULTS, spendPerPoint: 15_000 });
    const phone = nextPhone();
    const bill = randomUUID();
    for (const minute of [0, 5, 10]) await apply(round(menu, bill, phone, minute), at(30));
    // Per round: floor(20.000 / 15.000) = 1 each, 3 in all. Per payment: floor(60.000 / 15.000) = 4.
    expect(await balance(menu, phone)).toBe(4);
    const rows = await crm.selectFrom("crm_orders").select(["points_earned"]).where("merchant_id", "=", menu.merchantId).where("bill_ref", "=", bill).orderBy("ordered_at").execute();
    expect(rows.map((r) => r.points_earned)).toEqual([4, 0, 0]);
    expect(await ledgerViolations(crm, menu.merchantId)).toEqual([]);
  });

  it("B1 another number on the same bill earns on its own round only (rule 2)", async () => {
    const menu = await seedMerchant(db, "bill-nomor-sendiri");
    await saveProgram(crm, menu.merchantId, { ...PROGRAM_DEFAULTS, spendPerPoint: 15_000 });
    const [cashier, own] = [nextPhone(), nextPhone()];
    const bill = randomUUID();
    await apply(round(menu, bill, cashier, 0), at(30));
    await apply(round(menu, bill, own, 5), at(30));
    await apply(round(menu, bill, cashier, 10), at(30));
    expect(await balance(menu, cashier)).toBe(2);
    expect(await balance(menu, own)).toBe(1);
  });

  it("B2 stamps: three rounds each under the minimum, together over it, give exactly one stamp in any apply order", async () => {
    for (const order of [
      [0, 1, 2],
      [2, 0, 1],
    ]) {
      const menu = await seedMerchant(db, `bill-stempel-${order.join("")}`);
      await saveProgram(crm, menu.merchantId, { ...PROGRAM_DEFAULTS, mode: "stamps", stampMinSpend: 50_000, stampRewardDishId: menu.dishes["Kopi Susu"].id }, {
        dishes: new Map(Object.entries(menu.dishes).map(([name, dish]) => [dish.id, name])),
      });
      const phone = nextPhone();
      const bill = randomUUID();
      const rounds = [0, 5, 10].map((minute) => round(menu, bill, phone, minute));
      for (const i of order) await apply(rounds[i], at(30));
      // Applying all again (a replayed relay) changes nothing.
      for (const r of rounds) await apply(r, at(31));
      expect(await balance(menu, phone)).toBe(1);
      expect(await ledgerViolations(crm, menu.merchantId)).toEqual([]);
    }
  });

  it("B2 guard: the same three orders with no bill give no stamp each, as before (one per order)", async () => {
    const menu = await seedMerchant(db, "tanpa-bill-stempel");
    await saveProgram(crm, menu.merchantId, { ...PROGRAM_DEFAULTS, mode: "stamps", stampMinSpend: 15_000, stampRewardDishId: menu.dishes["Kopi Susu"].id }, {
      dishes: new Map(Object.entries(menu.dishes).map(([name, dish]) => [dish.id, name])),
    });
    const phone = nextPhone();
    for (const minute of [0, 5, 10]) await apply(round(menu, null, phone, minute), at(30));
    expect(await balance(menu, phone)).toBe(3);
  });

  it("B4 a part refund taking the bill under the stamp minimum takes the stamp back", async () => {
    const menu = await seedMerchant(db, "bill-stempel-refund");
    await saveProgram(crm, menu.merchantId, { ...PROGRAM_DEFAULTS, mode: "stamps", stampMinSpend: 50_000, stampRewardDishId: menu.dishes["Kopi Susu"].id }, {
      dishes: new Map(Object.entries(menu.dishes).map(([name, dish]) => [dish.id, name])),
    });
    const phone = nextPhone();
    const bill = randomUUID();
    const rounds = [0, 5, 10].map((minute) => round(menu, bill, phone, minute));
    for (const r of rounds) await apply(r, at(30));
    expect(await balance(menu, phone)).toBe(1);
    // Rp15.000 back on the second round: 45.000 left, under 50.000.
    await apply({ ...rounds[1], refundedAmount: 15_000 }, at(40));
    expect(await balance(menu, phone)).toBe(0);
    expect(await ledgerViolations(crm, menu.merchantId)).toEqual([]);
  });

  it("B5 the first-order WhatsApp names the bill's final balance, not the first round's (QA #664)", async () => {
    const menu = await seedMerchant(db, "bill-pesan-saldo");
    await saveProgram(crm, menu.merchantId, { ...PROGRAM_DEFAULTS, spendPerPoint: 10_000 });
    const templateId = await saveTemplate(crm, menu.merchantId, null, {
      name: "Terima kasih",
      channel: "whatsapp",
      purpose: "transactional",
      subject: null,
      body: "Terima kasih {{nama}}! Saldo sekarang {{poin}} poin.",
      providerTemplateName: null,
    });
    await saveAutomation(crm, menu.merchantId, null, { name: "Terima kasih", trigger: "first_order", days: 0, templateId, voucherProgramId: null, cooldownDays: 0, isActive: true });
    const phone = nextPhone();
    const bill = randomUUID();
    for (const minute of [0, 5, 10]) await apply(proven(menu, bill, phone, minute), at(30));
    expect(await balance(menu, phone)).toBe(6);
    const sent = await crm.selectFrom("crm_messages").select(["body", "variables"]).where("merchant_id", "=", menu.merchantId).where("template_id", "=", templateId).execute();
    expect(sent).toHaveLength(1);
    expect(sent[0].body).toMatch(/Saldo sekarang 6 poin\.$/);
  });

  it("B5 the same message names the level the whole bill reached, with the balance (Hermes on #666)", async () => {
    const menu = await seedMerchant(db, "bill-pesan-level");
    await saveProgram(crm, menu.merchantId, { ...PROGRAM_DEFAULTS, spendPerPoint: 10_000 });
    const tiers = await listTiers(crm, menu.merchantId);
    // The second level from Rp50.000: one round (Rp20.000) is under it, the bill (Rp60.000) over it.
    await saveTiers(
      crm,
      menu.merchantId,
      tiers.map((t) => ({ id: t.id, name: t.name, minSpend: t.rank === 0 ? 0 : 50_000 * t.rank ** 2, earnMultiplier: t.earnMultiplier, benefits: null, color: t.color })),
    );
    const templateId = await saveTemplate(crm, menu.merchantId, null, {
      name: "Terima kasih",
      channel: "whatsapp",
      purpose: "transactional",
      subject: null,
      body: "Saldo {{poin}} poin, level {{tier}}.",
      providerTemplateName: null,
    });
    await saveAutomation(crm, menu.merchantId, null, { name: "Terima kasih", trigger: "first_order", days: 0, templateId, voucherProgramId: null, cooldownDays: 0, isActive: true });
    const phone = nextPhone();
    const bill = randomUUID();
    await apply(proven(menu, bill, phone, 0), at(30));
    const first = await crm.selectFrom("crm_messages").select("body").where("template_id", "=", templateId).executeTakeFirstOrThrow();
    expect(first.body).toBe(`Saldo 2 poin, level ${tiers.find((t) => t.rank === 0)!.name}.`);
    for (const minute of [5, 10]) await apply(proven(menu, bill, phone, minute), at(30));
    const id = (await identifyCustomer(crm, menu.merchantId, { phone }, T0))!.customerId;
    const now = await crm
      .selectFrom("crm_customers as c")
      .innerJoin("crm_tiers as t", "t.id", "c.tier_id")
      .select(["c.points_balance", "t.name"])
      .where("c.id", "=", id)
      .executeTakeFirstOrThrow();
    expect(now.name).toBe(tiers.find((t) => t.rank === 1)!.name);
    const sent = await crm.selectFrom("crm_messages").select("body").where("template_id", "=", templateId).execute();
    expect(sent.map((m) => m.body)).toEqual([`Saldo ${Number(now.points_balance)} poin, level ${now.name}.`]);
  });

  const account = async (menu: Menu, minSpend: (rank: number) => number, body: string, trigger: "first_order" | "tier_upgraded") => {
    const tiers = await listTiers(crm, menu.merchantId);
    await saveTiers(crm, menu.merchantId, tiers.map((t) => ({ id: t.id, name: t.name, minSpend: minSpend(t.rank), earnMultiplier: t.earnMultiplier, benefits: null, color: t.color })));
    const templateId = await saveTemplate(crm, menu.merchantId, null, { name: trigger, channel: "whatsapp", purpose: "transactional", subject: null, body, providerTemplateName: null });
    await saveAutomation(crm, menu.merchantId, null, { name: trigger, trigger, days: 0, templateId, voucherProgramId: null, cooldownDays: 0, isActive: true });
    return { templateId, level: (rank: number) => tiers.find((t) => t.rank === rank)!.name };
  };

  it("B5 a level crossed on spend alone, with no point moving, is named too (Hermes on #669)", async () => {
    const menu = await seedMerchant(db, "bill-pesan-level-belanja");
    // Rp50.000 a point: Rp20.000 and Rp40.000 both earn 0, but Rp40.000 crosses a level at Rp30.000.
    await saveProgram(crm, menu.merchantId, { ...PROGRAM_DEFAULTS, spendPerPoint: 50_000 });
    const { templateId, level } = await account(menu, (rank) => (rank === 0 ? 0 : 30_000 * rank ** 3), "Saldo {{poin}} poin, level {{tier}}.", "first_order");
    const phone = nextPhone();
    const bill = randomUUID();
    await apply(proven(menu, bill, phone, 0), at(30));
    await apply(proven(menu, bill, phone, 5), at(30));
    const sent = await crm.selectFrom("crm_messages").select("body").where("template_id", "=", templateId).execute();
    expect(sent.map((m) => m.body)).toEqual([`Saldo 0 poin, level ${level(1)}.`]);
  });

  it("B5 a level-up message keeps the level it was queued for; the next level queues its own (Hermes on #669)", async () => {
    const menu = await seedMerchant(db, "bill-pesan-naik-level");
    await saveProgram(crm, menu.merchantId, { ...PROGRAM_DEFAULTS, spendPerPoint: 10_000 });
    // Round 1 (Rp20.000) reaches the second level, the bill (Rp60.000) the third.
    const { templateId, level } = await account(menu, (rank) => [0, 15_000, 50_000, 5_000_000][rank] ?? 9_000_000 * rank, "Sekarang level {{tier}}, saldo {{poin}} poin.", "tier_upgraded");
    const phone = nextPhone();
    const bill = randomUUID();
    for (const minute of [0, 5, 10]) await apply(proven(menu, bill, phone, minute), at(30));
    const sent = await crm.selectFrom("crm_messages").select("body").where("template_id", "=", templateId).orderBy("created_at").orderBy("body").execute();
    // Each keeps its level; the balance is the bill's, in both (Hermes on #671).
    const points = await balance(menu, phone);
    expect(sent.map((m) => m.body).sort()).toEqual([`Sekarang level ${level(1)}, saldo ${points} poin.`, `Sekarang level ${level(2)}, saldo ${points} poin.`].sort());
  });

  it("B5 guard: a message the sender already claimed keeps the text it is being sent with", async () => {
    const menu = await seedMerchant(db, "bill-pesan-terkirim");
    await saveProgram(crm, menu.merchantId, { ...PROGRAM_DEFAULTS, spendPerPoint: 10_000 });
    const templateId = await saveTemplate(crm, menu.merchantId, null, {
      name: "Terima kasih",
      channel: "whatsapp",
      purpose: "transactional",
      subject: null,
      body: "Saldo sekarang {{poin}} poin.",
      providerTemplateName: null,
    });
    await saveAutomation(crm, menu.merchantId, null, { name: "Terima kasih", trigger: "first_order", days: 0, templateId, voucherProgramId: null, cooldownDays: 0, isActive: true });
    const phone = nextPhone();
    const bill = randomUUID();
    await apply(proven(menu, bill, phone, 0), at(30));
    await crm.updateTable("crm_messages").set({ claimed_at: at(31) }).where("template_id", "=", templateId).execute();
    await apply(proven(menu, bill, phone, 5), at(32));
    const sent = await crm.selectFrom("crm_messages").select("body").where("template_id", "=", templateId).executeTakeFirstOrThrow();
    expect(sent.body).toBe("Saldo sekarang 2 poin.");
  });

  it("B4 points: a full refund of the lead round moves the earning to what is left, and the balance never goes below zero", async () => {
    const menu = await seedMerchant(db, "bill-poin-refund");
    await saveProgram(crm, menu.merchantId, { ...PROGRAM_DEFAULTS, spendPerPoint: 10_000 });
    const phone = nextPhone();
    const bill = randomUUID();
    const rounds = [0, 5, 10].map((minute) => round(menu, bill, phone, minute));
    for (const r of rounds) await apply(r, at(30));
    expect(await balance(menu, phone)).toBe(6);
    await apply({ ...rounds[0], status: "refunded", paymentStatus: "refunded", refundedAmount: 20_000 }, at(40));
    expect(await balance(menu, phone)).toBe(4);
    const rows = await crm.selectFrom("crm_orders").select(["points_earned"]).where("bill_ref", "=", bill).orderBy("ordered_at").execute();
    expect(rows.map((r) => r.points_earned)).toEqual([0, 4, 0]);
    expect(await ledgerViolations(crm, menu.merchantId)).toEqual([]);
  });
});
