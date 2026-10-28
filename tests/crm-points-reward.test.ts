import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { crmDb, inTransaction, type CrmDb } from "@/server/crm/db";
import { identifyCustomer, markVerified } from "@/server/crm/customers";
import { guestLoyalty } from "@/server/crm/guest";
import { creditPoints } from "@/server/crm/points";
import { canAddReward, initialRewardForm } from "@/app/admin/(app)/m/[merchant]/crm/_lib/reward-form";
import { PROGRAM_DEFAULTS, saveProgram } from "@/server/crm/program";
import { POINTS_REWARD_DEFAULT, activePointsReward, addPointsReward } from "@/server/crm/reward";
import { STARTER_PRESETS } from "@/server/crm/starter";
import { redeemReward, saveVoucherProgram } from "@/server/crm/vouchers";
import { ALWAYS_ON_SALE, freshDatabase, seedMerchant, testDatabaseUrl, type Menu } from "./crm-fixtures";

vi.mock("server-only", () => ({}));

const read = (file: string) => readFileSync(path.join(process.cwd(), file), "utf8");
const CRM_UI = "src/app/admin/(app)/m/[merchant]/crm";

describe("the points reward card (#558)", () => {
  it("starts from the Paket awal reward: 50 poin, berlaku 30 hari", () => {
    expect(POINTS_REWARD_DEFAULT).toBe(STARTER_PRESETS.points.reward);
    expect(POINTS_REWARD_DEFAULT).toEqual({ pointsCost: 50, validDays: 30 });
  });

  it("starts with the first most ordered dish and the Paket awal points, so one tap saves", () => {
    const card = { choices: [{ id: "kopi" }, { id: "teh" }, { id: "roti" }], pointsCost: POINTS_REWARD_DEFAULT.pointsCost! };
    const form = initialRewardForm(card);
    expect(form).toEqual({ dishId: "kopi", points: "50" });
    expect(canAddReward(form.dishId, false)).toBe(true);
    // Saving, or no item to pick (an empty list), keeps the button off.
    expect(canAddReward(form.dishId, true)).toBe(false);
    expect(canAddReward(initialRewardForm({ choices: [], pointsCost: 50 }).dishId, false)).toBe(false);
  });

  it("wires the card to that start and to the programme rules", () => {
    const card = read(`${CRM_UI}/_ui/PointsReward.tsx`);
    expect(card).toContain("initialRewardForm(card)");
    expect(card).toContain("canAddReward(dishId, pending)");
    const loader = read(`${CRM_UI}/_lib/reward.ts`);
    expect(loader).toContain("POINTS_REWARD_DEFAULT.pointsCost");
    expect(loader).toContain('program.mode !== "points"');
    expect(read(`${CRM_UI}/program/page.tsx`)).toContain("<PointsReward");
    expect(read(`${CRM_UI}/reward-actions.ts`)).toMatch(/hasPermission\(access, "crm.write"\)/);
  });
});

describe.skipIf(!testDatabaseUrl)("add a points reward against PostgreSQL (#558)", () => {
  let db: Kysely<DB>;
  let crm: CrmDb;
  const NOW = new Date("2026-10-28T03:00:00Z");
  const names = (m: Menu) => new Map(Object.entries(m.dishes).map(([name, d]) => [d.id, name]));
  const rewards = (merchantId: string) =>
    crm
      .selectFrom("crm_voucher_programs")
      .select(["name", "discount_type", "free_dish_id", "points_cost", "valid_days", "per_customer_limit", "is_active", "is_one_off", "min_tier_rank"])
      .where("merchant_id", "=", merchantId)
      .execute();
  const saved = async (slug: string) => {
    const menu = await seedMerchant(db, slug);
    await saveProgram(crm, menu.merchantId, PROGRAM_DEFAULTS, { now: NOW });
    return menu;
  };

  beforeAll(async () => {
    db = await freshDatabase();
    crm = crmDb(db);
  });
  afterEach(() => {
    vi.doUnmock("@/server/db/client");
  });
  afterAll(async () => {
    await db?.destroy();
  });

  it("adds Gratis <item> for 50 poin, valid 30 days, once per customer, for a saved programme with no reward", async () => {
    const menu = await saved("hadiah-a");
    expect(await activePointsReward(crm, menu.merchantId, NOW)).toBeNull();
    const result = await addPointsReward(crm, menu.merchantId, { dishId: menu.dishes["Kopi Susu"].id, pointsCost: POINTS_REWARD_DEFAULT.pointsCost! }, names(menu), NOW);
    expect(result).toMatchObject({ name: "Gratis Kopi Susu", pointsCost: 50, duplicate: false });
    expect(await rewards(menu.merchantId)).toEqual([
      { name: "Gratis Kopi Susu", discount_type: "free_dish", free_dish_id: menu.dishes["Kopi Susu"].id, points_cost: 50, valid_days: 30, per_customer_limit: 1, is_active: true, is_one_off: false, min_tier_rank: 0 },
    ]);
    expect(await activePointsReward(crm, menu.merchantId, NOW)).toMatchObject({ id: result.id, pointsCost: 50 });
  });

  it("gives a reader the reward that is on and no form, and a writer with none the form (#638)", async () => {
    vi.doMock("@/server/db/client", () => ({ getDb: () => db }));
    const { loadRewardCard } = await import("@/app/admin/(app)/m/[merchant]/crm/_lib/reward");
    const menu = await saved("hadiah-r");
    const access = (permissions: string[]) => ({ merchantId: menu.merchantId, permissions: new Set(permissions) }) as unknown as Parameters<typeof loadRewardCard>[0];
    const reader = access(["crm.read"]);
    const writer = access(["crm.read", "crm.write"]);
    // Nothing is on yet: the reader sees nothing, the writer the form.
    expect(await loadRewardCard(reader, null, NOW)).toEqual({ card: null, existing: null });
    expect((await loadRewardCard(writer, null, NOW)).card).not.toBeNull();
    // A writer limited to some stores gets no form: points apply at every store.
    expect((await loadRewardCard(writer, ["00000000-0000-0000-0000-000000000001"], NOW)).card).toBeNull();
    await addPointsReward(crm, menu.merchantId, { dishId: menu.dishes["Kopi Susu"].id, pointsCost: 50 }, names(menu), NOW);
    // Once it is on, both get the reward and neither gets a form.
    for (const who of [reader, writer]) {
      expect(await loadRewardCard(who, null, NOW)).toEqual({ card: null, existing: { name: "Gratis Kopi Susu", pointsCost: 50, startsOn: null } });
    }
  });

  it("takes another number of points, and a double tap on the same reward is one reward", async () => {
    const menu = await saved("hadiah-b");
    const input = { dishId: menu.dishes.Croissant.id, pointsCost: 80 };
    const first = await addPointsReward(crm, menu.merchantId, input, names(menu), NOW);
    const [again, third] = await Promise.all([addPointsReward(crm, menu.merchantId, input, names(menu), NOW), addPointsReward(crm, menu.merchantId, input, names(menu), NOW)]);
    expect([again.id, third.id]).toEqual([first.id, first.id]);
    expect(again.duplicate && third.duplicate).toBe(true);
    expect(await rewards(menu.merchantId)).toHaveLength(1);
    expect((await rewards(menu.merchantId))[0].points_cost).toBe(80);
  });

  it("refuses a second, different reward, a dish from another merchant, and a bad number of points", async () => {
    const menu = await saved("hadiah-c");
    const other = await saved("hadiah-d");
    await addPointsReward(crm, menu.merchantId, { dishId: menu.dishes.Croissant.id, pointsCost: 50 }, names(menu), NOW);
    await expect(addPointsReward(crm, menu.merchantId, { dishId: menu.dishes["Kopi Susu"].id, pointsCost: 50 }, names(menu), NOW)).rejects.toThrow(/Sudah ada hadiah poin/);
    await expect(addPointsReward(crm, other.merchantId, { dishId: menu.dishes["Kopi Susu"].id, pointsCost: 50 }, names(other), NOW)).rejects.toThrow(/tidak ditemukan/);
    for (const pointsCost of [0, -5, 2.5, 1_000_001]) {
      await expect(addPointsReward(crm, other.merchantId, { dishId: other.dishes["Kopi Susu"].id, pointsCost }, names(other), NOW), String(pointsCost)).rejects.toThrow(/angka bulat/);
    }
    // The other merchant is untouched.
    expect(await rewards(other.merchantId)).toEqual([]);
  });

  it("refuses an unsaved programme and a stamp card", async () => {
    const fresh = await seedMerchant(db, "hadiah-e");
    await expect(addPointsReward(crm, fresh.merchantId, { dishId: fresh.dishes["Kopi Susu"].id, pointsCost: 50 }, names(fresh), NOW)).rejects.toThrow(/Mulai program poin/);
    const stamps = await seedMerchant(db, "hadiah-f");
    await saveProgram(crm, stamps.merchantId, { ...PROGRAM_DEFAULTS, mode: "stamps", stampRewardDishId: stamps.dishes.Croissant.id }, { now: NOW, dishes: names(stamps) });
    await expect(addPointsReward(crm, stamps.merchantId, { dishId: stamps.dishes["Kopi Susu"].id, pointsCost: 50 }, names(stamps), NOW)).rejects.toThrow(/kartu stempel/);
    // The stamp card's own reward is hidden from the catalogue and is not a points reward.
    expect(await activePointsReward(crm, stamps.merchantId, NOW)).toBeNull();
  });

  it("offers the card again when the only reward is switched off, past its end date, or made for one promo", async () => {
    const menu = await saved("hadiah-g");
    const base = {
      name: "Gratis Americano", discountType: "free_dish" as const, value: 0, maxDiscount: null, minSpend: 0, freeDishId: menu.dishes.Americano.id, storeIds: null, channels: null,
      sharedCode: null, validDays: 30, startsAt: null, endsAt: null, usageLimit: null, perCustomerLimit: 1, pointsCost: 50, minTierRank: 0, isActive: true,
    };
    const off = await saveVoucherProgram(crm, menu.merchantId, null, { ...base, isActive: false });
    expect(await activePointsReward(crm, menu.merchantId, NOW)).toBeNull();
    await saveVoucherProgram(crm, menu.merchantId, null, { ...base, endsAt: new Date(NOW.getTime() - 86_400_000) });
    expect(await activePointsReward(crm, menu.merchantId, NOW)).toBeNull();
    await saveVoucherProgram(crm, menu.merchantId, null, base, undefined, true);
    expect(await activePointsReward(crm, menu.merchantId, NOW)).toBeNull();
    expect(off).toBeTruthy();
    // A reward that is on ends the offer.
    await saveVoucherProgram(crm, menu.merchantId, null, base);
    expect(await activePointsReward(crm, menu.merchantId, NOW)).toMatchObject({ pointsCost: 50 });
  });

  it("answers a double tap with the name the reward has now, not the name worked out again", async () => {
    const menu = await saved("hadiah-i");
    const input = { dishId: menu.dishes.Croissant.id, pointsCost: 50 };
    const first = await addPointsReward(crm, menu.merchantId, input, names(menu), NOW);
    await crm.updateTable("crm_voucher_programs").set({ name: "Croissant gratis, spesial" }).where("id", "=", first.id).execute();
    expect(await addPointsReward(crm, menu.merchantId, input, names(menu), NOW)).toMatchObject({ id: first.id, name: "Croissant gratis, spesial", duplicate: true });
  });

  it("counts a reward that starts later as on, and says when it starts, so a second one cannot overlap it", async () => {
    const menu = await saved("hadiah-j");
    const starts = new Date(NOW.getTime() + 7 * 86_400_000);
    const id = await saveVoucherProgram(crm, menu.merchantId, null, {
      name: "Gratis Americano", discountType: "free_dish", value: 0, maxDiscount: null, minSpend: 0, freeDishId: menu.dishes.Americano.id, storeIds: null, channels: null,
      sharedCode: null, validDays: 30, startsAt: starts, endsAt: null, usageLimit: null, perCustomerLimit: 1, pointsCost: 50, minTierRank: 0, isActive: true,
    });
    expect(await activePointsReward(crm, menu.merchantId, NOW)).toMatchObject({ id, startsAt: starts });
    await expect(addPointsReward(crm, menu.merchantId, { dishId: menu.dishes.Croissant.id, pointsCost: 50 }, names(menu), NOW)).rejects.toThrow(/Sudah ada hadiah poin/);
    expect(read(`${CRM_UI}/_ui/PointsReward.tsx`)).toContain("dijadwalkan mulai");
  });

  it("prefers the reward that is live today over an older one that starts later", async () => {
    const menu = await saved("hadiah-k");
    const base = {
      discountType: "free_dish" as const, value: 0, maxDiscount: null, minSpend: 0, storeIds: null, channels: null, sharedCode: null, validDays: 30, endsAt: null,
      usageLimit: null, perCustomerLimit: 1, pointsCost: 50, minTierRank: 0, isActive: true,
    };
    const later = new Date(NOW.getTime() + 7 * 86_400_000);
    await saveVoucherProgram(crm, menu.merchantId, null, { ...base, name: "Gratis Americano", freeDishId: menu.dishes.Americano.id, startsAt: later });
    const live = await saveVoucherProgram(crm, menu.merchantId, null, { ...base, name: "Gratis Croissant", freeDishId: menu.dishes.Croissant.id, startsAt: null });
    expect(await activePointsReward(crm, menu.merchantId, NOW)).toMatchObject({ id: live, startsAt: null });
    // Once only the scheduled one is left, it is the one named.
    await crm.updateTable("crm_voucher_programs").set({ is_active: false }).where("id", "=", live).execute();
    expect(await activePointsReward(crm, menu.merchantId, NOW)).toMatchObject({ startsAt: later });
  });

  it("is a reward a guest sees at the store and a member can redeem with points, as at the till", async () => {
    const menu = await saved("hadiah-h");
    const added = await addPointsReward(crm, menu.merchantId, { dishId: menu.dishes["Kopi Susu"].id, pointsCost: 50 }, names(menu), NOW);
    const phone = "+6281234567890";
    const { customerId } = (await identifyCustomer(crm, menu.merchantId, { phone }, NOW))!;
    const loyalty = () => guestLoyalty(crm, { merchantId: menu.merchantId, storeId: menu.storeIds[0], phone, now: NOW, rewardOnSale: ALWAYS_ON_SALE });
    expect((await loyalty()).member!.rewards).toEqual([expect.objectContaining({ programId: added.id, name: "Gratis Kopi Susu", pointsCost: 50, affordable: false })]);
    await markVerified(crm, menu.merchantId, customerId, "phone", NOW, ALWAYS_ON_SALE);
    await expect(redeemReward(crm, { merchantId: menu.merchantId, customerId, programId: added.id, now: NOW })).rejects.toThrow(/poin/i);
    await inTransaction(crm, (trx) =>
      creditPoints(trx, { merchantId: menu.merchantId, customerId, kind: "earn", points: 60, idempotencyKey: "reward-558", now: NOW, expiresAt: new Date(NOW.getTime() + 365 * 86_400_000) }),
    );
    expect((await loyalty()).member!.rewards[0]).toMatchObject({ affordable: true });
    const bought = await redeemReward(crm, { merchantId: menu.merchantId, customerId, programId: added.id, now: NOW });
    expect(bought.pointsSpent).toBe(50);
    expect(bought.expiresAt.getTime()).toBe(NOW.getTime() + 30 * 86_400_000);
  });
});
