import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { crmDb, type CrmDb } from "@/server/crm/db";
import { CrmError } from "@/server/crm/errors";
import { getCustomer, identifyCustomer, listCustomers, markVerified } from "@/server/crm/customers";
import { applyOrderSnapshot, listCustomerOrders } from "@/server/crm/orders";
import { creditPoints, holdPointsForOrder, listLedger, releaseExpiredHolds } from "@/server/crm/points";
import { listTiers } from "@/server/crm/program";
import { recommendationPerformance } from "@/server/crm/recommendations";
import { crmOverview } from "@/server/crm/reports";
import { assertCustomerInScope, programInScope, requireAllStores, storesInScope } from "@/server/crm/scope";
import { countSegment, sampleSegment, saveSegment } from "@/server/crm/segments";
import {
  holdVoucherForOrder,
  issueVoucher,
  listVoucherPrograms,
  redeemReward,
  saveVoucherProgram,
  validateVoucherProgram,
  voidVoucher,
  type DiscountType,
  type VoucherProgramInput,
} from "@/server/crm/vouchers";
import { ALWAYS_ON_SALE, freshDatabase, ledgerViolations, orderSnapshot, seedMerchant, testDatabaseUrl, type Menu } from "./crm-fixtures";

vi.mock("server-only", () => ({}));

const day = 86_400_000;
const T0 = new Date("2026-03-02T04:00:00Z"); // 11:00 WIB on a Monday

const base: VoucherProgramInput = {
  name: "Diskon Rp10.000",
  discountType: "amount",
  value: 10000,
  maxDiscount: null,
  minSpend: 0,
  freeDishId: null,
  storeIds: null,
  channels: null,
  sharedCode: null,
  validDays: 30,
  startsAt: null,
  endsAt: null,
  usageLimit: null,
  perCustomerLimit: 1,
  pointsCost: null,
  minTierRank: 0,
  isActive: true,
};

describe("CRM rules that need no database", () => {
  it("refuses an unknown discount type before it reaches the table", () => {
    expect(() => validateVoucherProgram({ ...base, discountType: "cashback" as DiscountType })).toThrow(CrmError);
    expect(() => validateVoucherProgram({ ...base, discountType: "" as DiscountType })).toThrow(/jenis diskon/);
    expect(() => validateVoucherProgram(base)).not.toThrow();
  });

  it("lets only staff of every store change merchant-wide settings", () => {
    expect(() => requireAllStores(null, "voucher")).not.toThrow();
    expect(() => requireAllStores(["a"], "voucher")).toThrow("Akun Anda hanya mengelola cabang tertentu, jadi tidak bisa mengubah voucher untuk semua cabang.");
  });

  it("shows a voucher programme to limited staff only when it is valid at one of their stores", () => {
    expect(programInScope({ storeIds: null }, ["s1"])).toBe(true);
    expect(programInScope({ storeIds: ["s1", "s2"] }, ["s2"])).toBe(true);
    expect(programInScope({ storeIds: ["s1"] }, ["s2"])).toBe(false);
    expect(programInScope({ storeIds: ["s1"] }, null)).toBe(true);
    expect([...storesInScope(["s1", "s2", "s3"], ["s2", "other"])]).toEqual(["s2"]);
    expect([...storesInScope(["s1", "s2"], null)]).toEqual(["s1", "s2"]);
  });
});

describe.skipIf(!testDatabaseUrl)("CRM review fixes against PostgreSQL", () => {
  let db: Kysely<DB>;
  let crm: CrmDb;
  let menu: Menu;
  let other: Menu;
  const at = (days: number, minutes = 0) => new Date(T0.getTime() + days * day + minutes * 60_000);
  const inTx = <T,>(work: (trx: CrmDb) => Promise<T>) => db.transaction().execute((trx) => work(crmDb(trx)));

  beforeAll(async () => {
    db = await freshDatabase();
    crm = crmDb(db);
    menu = await seedMerchant(db, "nostro");
    other = await seedMerchant(db, "kopi-lain");
  });

  afterAll(async () => {
    await db?.destroy();
  });

  describe("store scope for staff who manage only some stores", () => {
    // Tebet is store 0, Blok M store 1. Ani orders at Tebet, Budi at Blok M, Citra at both.
    let ani: string;
    let budi: string;
    let citra: string;
    let tebet: string[];
    let blokM: string[];

    beforeAll(async () => {
      tebet = [menu.storeIds[0]];
      blokM = [menu.storeIds[1]];
      const order = async (phone: string, storeIndex: number, dish: string, days: number) =>
        (await applyOrderSnapshot(crm, orderSnapshot(menu, { phone, storeIndex, lines: [{ dish }], at: at(days) }), at(days), { rewardOnSale: ALWAYS_ON_SALE })).customerId!;
      ani = await order("081300000001", 0, "Kopi Susu", 0);
      budi = await order("081300000002", 1, "Rice Bowl Beef Teriyaki", 0);
      citra = await order("081300000003", 0, "Croissant", 1);
      await order("081300000003", 1, "Nasi Ayam Sambal Matah", 2);
    });

    it("lists and opens only customers who ordered at the staff member's stores", async () => {
      const all = await listCustomers(crm, menu.merchantId, { pageSize: 100 });
      expect(all.items.map((c) => c.id).sort()).toEqual([ani, budi, citra].sort());
      const atTebet = await listCustomers(crm, menu.merchantId, { pageSize: 100, scope: tebet });
      expect(atTebet.total).toBe(2);
      expect(atTebet.items.map((c) => c.id).sort()).toEqual([ani, citra].sort());
      expect(await listCustomers(crm, menu.merchantId, { scope: [] })).toMatchObject({ total: 0, items: [] });

      expect(await getCustomer(crm, menu.merchantId, budi, at(3), tebet)).toBeNull();
      expect(await getCustomer(crm, menu.merchantId, citra, at(3), tebet)).not.toBeNull();
      expect(await getCustomer(crm, menu.merchantId, budi, at(3), null)).not.toBeNull();
      await expect(assertCustomerInScope(crm, menu.merchantId, budi, tebet)).rejects.toThrow("Pelanggan tidak ditemukan.");
      await expect(assertCustomerInScope(crm, menu.merchantId, ani, tebet)).resolves.toBeUndefined();
      await expect(assertCustomerInScope(crm, menu.merchantId, budi, null)).resolves.toBeUndefined();
    });

    it("shows a shared customer's orders from the staff member's stores only", async () => {
      expect(await listCustomerOrders(crm, menu.merchantId, citra, 20)).toHaveLength(2);
      const mine = await listCustomerOrders(crm, menu.merchantId, citra, 20, tebet);
      expect(mine.map((o) => o.items[0].name)).toEqual(["Croissant"]);
      expect(await listCustomerOrders(crm, menu.merchantId, citra, 20, [])).toEqual([]);
    });

    it("builds the overview from the staff member's stores", async () => {
      const whole = await crmOverview(crm, menu.merchantId, at(-1), at(10));
      const scoped = await crmOverview(crm, menu.merchantId, at(-1), at(10), blokM);
      expect(whole.members).toBe(3);
      expect(scoped.members).toBe(2);
      expect(scoped.tiers.reduce((s, t) => s + t.members, 0)).toBe(2);
      // Blok M sold one rice bowl and one nasi ayam: 55.000 + 48.000.
      expect(scoped.memberRevenue).toBe(103_000);
      expect(scoped.daily.reduce((s, d) => s + d.memberRevenue, 0)).toBe(103_000);
      expect(scoped.identification).toEqual([{ source: "qr_table", orders: 2, identified: 2 }]);
      const points = await crm
        .selectFrom("crm_customers")
        .select((eb) => eb.fn.sum<string>("points_balance").as("s"))
        .where("id", "in", [budi, citra])
        .executeTakeFirstOrThrow();
      expect(scoped.points.outstanding).toBe(Number(points.s));
      expect(whole.memberRevenue).toBeGreaterThan(scoped.memberRevenue);
    });

    it("counts recommendation results at the staff member's stores", async () => {
      await crm
        .insertInto("crm_offer_impressions")
        .values([
          { merchant_id: menu.merchantId, reco_source: "popular", store_id: menu.storeIds[0], placement: "cart", dish_id: menu.dishes.Croissant.id, shown_at: at(1) },
          { merchant_id: menu.merchantId, reco_source: "popular", store_id: menu.storeIds[1], placement: "cart", dish_id: menu.dishes.Croissant.id, shown_at: at(1) },
          { merchant_id: menu.merchantId, reco_source: "popular", store_id: menu.storeIds[1], placement: "cart", dish_id: menu.dishes.Croissant.id, shown_at: at(1) },
        ])
        .execute();
      const popular = async (scope: string[] | null) => (await recommendationPerformance(crm, menu.merchantId, at(0), scope)).find((r) => r.source === "popular")!.shown;
      expect(await popular(null)).toBe(3);
      expect(await popular(tebet)).toBe(1);
      expect(await popular(blokM)).toBe(2);
    });

    it("hides voucher programmes limited to other stores and scopes their numbers", async () => {
      const everywhere = await saveVoucherProgram(crm, menu.merchantId, null, { ...base, name: "Semua toko" });
      const tebetOnly = await saveVoucherProgram(crm, menu.merchantId, null, { ...base, name: "Khusus Tebet", storeIds: tebet });
      const blokMOnly = await saveVoucherProgram(crm, menu.merchantId, null, { ...base, name: "Khusus Blok M", storeIds: blokM });
      await inTx((trx) => issueVoucher(trx as never, { merchantId: menu.merchantId, programId: everywhere, customerId: ani, reason: "manual", now: at(3) }));
      await inTx((trx) => issueVoucher(trx as never, { merchantId: menu.merchantId, programId: everywhere, customerId: budi, reason: "manual", now: at(3) }));

      const seen = await listVoucherPrograms(crm, menu.merchantId, tebet);
      expect(seen.map((p) => p.id).sort()).toEqual([everywhere, tebetOnly].sort());
      expect(seen.find((p) => p.id === everywhere)?.issued).toBe(1);
      const all = await listVoucherPrograms(crm, menu.merchantId);
      expect(all.map((p) => p.id)).toContain(blokMOnly);
      expect(all.find((p) => p.id === everywhere)?.issued).toBe(2);
    });

    it("lets limited staff void only vouchers of their stores' customers", async () => {
      const programId = await saveVoucherProgram(crm, menu.merchantId, null, { ...base, name: "Maaf" });
      const budis = await inTx((trx) => issueVoucher(trx as never, { merchantId: menu.merchantId, programId, customerId: budi, reason: "apology", now: at(3) }));
      const anis = await inTx((trx) => issueVoucher(trx as never, { merchantId: menu.merchantId, programId, customerId: ani, reason: "apology", now: at(3) }));
      await expect(voidVoucher(crm, menu.merchantId, budis.id, tebet)).rejects.toThrow("Pelanggan tidak ditemukan.");
      await voidVoucher(crm, menu.merchantId, anis.id, tebet);
      await voidVoucher(crm, menu.merchantId, budis.id, null);
    });

    it("counts and samples a segment over the staff member's customers", async () => {
      expect(await countSegment(crm, menu.merchantId, {}, at(3))).toBe(3);
      expect(await countSegment(crm, menu.merchantId, {}, at(3), tebet)).toBe(2);
      const sample = await sampleSegment(crm, menu.merchantId, {}, at(3), 8, blokM);
      expect(sample.map((c) => c.id).sort()).toEqual([budi, citra].sort());
    });
  });

  describe("vouchers", () => {
    it("never lets racing guests go over a personal voucher programme's quota", async () => {
      const programId = await saveVoucherProgram(crm, menu.merchantId, null, { ...base, name: "Kuota dua", usageLimit: 2 });
      const guests = await Promise.all(
        Array.from({ length: 6 }, (_, i) => identifyCustomer(crm, menu.merchantId, { phone: `08131100${String(i).padStart(4, "0")}` }, at(4)).then((c) => c!.customerId)),
      );
      const vouchers = [];
      for (const customerId of guests) {
        vouchers.push(await inTx((trx) => issueVoucher(trx as never, { merchantId: menu.merchantId, programId, customerId, reason: "campaign", now: at(4) })));
      }
      const holds = await Promise.all(
        vouchers.map((voucher, i) =>
          holdVoucherForOrder(crm, {
            holdUntil: null,
            merchantId: menu.merchantId,
            code: voucher.code,
            customerId: guests[i],
            storeId: menu.storeIds[0],
            channel: "dine_in",
            lines: [],
            subtotal: 50000,
            orderId: crypto.randomUUID(),
            now: at(4),
          }),
        ),
      );
      expect(holds.filter((h) => h.ok)).toHaveLength(2);
      expect(holds.filter((h) => !h.ok).every((h) => !h.ok && h.code === "quota")).toBe(true);
      const held = await crm.selectFrom("crm_voucher_redemptions").select("id").where("program_id", "=", programId).where("status", "<>", "released").execute();
      expect(held).toHaveLength(2);
    });

    it("refuses to issue a voucher to another merchant's customer with a message, not a database error", async () => {
      const programId = await saveVoucherProgram(crm, menu.merchantId, null, { ...base, name: "Sambutan" });
      const stranger = (await identifyCustomer(crm, other.merchantId, { phone: "081399999999" }, at(4)))!.customerId;
      for (const customerId of [stranger, crypto.randomUUID()]) {
        const attempt = inTx((trx) => issueVoucher(trx as never, { merchantId: menu.merchantId, programId, customerId, reason: "manual", now: at(4) }));
        await expect(attempt).rejects.toBeInstanceOf(CrmError);
        await expect(attempt).rejects.toThrow("Pelanggan tidak ditemukan.");
      }
    });

    it("refuses an unknown discount type with a message", async () => {
      await expect(saveVoucherProgram(crm, menu.merchantId, null, { ...base, discountType: "bogo" as DiscountType })).rejects.toBeInstanceOf(CrmError);
    });

    it("refuses stores and dishes that are not the merchant's", async () => {
      const known = { storeIds: new Set(menu.storeIds), dishIds: new Set(Object.values(menu.dishes).map((d) => d.id)) };
      await expect(saveVoucherProgram(crm, menu.merchantId, null, { ...base, name: "Toko lain", storeIds: [other.storeIds[0]] }, known)).rejects.toThrow(/Cabang/);
      await expect(saveVoucherProgram(crm, menu.merchantId, null, { ...base, name: "Toko palsu", storeIds: ["bukan-uuid"] }, known)).rejects.toThrow(/Cabang/);
      await expect(
        saveVoucherProgram(crm, menu.merchantId, null, { ...base, name: "Menu lain", discountType: "free_dish", value: 0, freeDishId: other.dishes.Croissant.id }, known),
      ).rejects.toThrow(/Menu gratis/);
      // Limited staff: only their own stores count as known.
      const limited = { ...known, storeIds: storesInScope(menu.storeIds, [menu.storeIds[0]]) };
      await expect(saveVoucherProgram(crm, menu.merchantId, null, { ...base, name: "Toko tetangga", storeIds: [menu.storeIds[1]] }, limited)).rejects.toThrow(/Cabang/);
      expect(await saveVoucherProgram(crm, menu.merchantId, null, { ...base, name: "Toko sendiri", storeIds: [menu.storeIds[0]] }, limited)).toBeTruthy();
    });

    it("needs a verified number to trade points for a reward", async () => {
      const customerId = (await applyOrderSnapshot(crm, orderSnapshot(menu, { phone: "081300000077", lines: [{ dish: "Rice Bowl Beef Teriyaki", qty: 4 }], at: at(5) }), at(5), { rewardOnSale: ALWAYS_ON_SALE }))
        .customerId!;
      const programId = await saveVoucherProgram(crm, menu.merchantId, null, { ...base, name: "Hadiah croissant", discountType: "free_dish", value: 0, freeDishId: menu.dishes.Croissant.id, pointsCost: 5 });
      const attempt = redeemReward(crm, { merchantId: menu.merchantId, customerId, programId, now: at(5) });
      await expect(attempt).rejects.toMatchObject({ code: "verification_required" });
      expect(await crm.selectFrom("crm_vouchers").select("id").where("customer_id", "=", customerId).execute()).toHaveLength(0);
      await markVerified(crm, menu.merchantId, customerId, "phone", at(5), ALWAYS_ON_SALE);
      expect(await redeemReward(crm, { merchantId: menu.merchantId, customerId, programId, now: at(5) })).toMatchObject({ pointsSpent: 5 });
    });
  });

  describe("segments", () => {
    it("refuses tiers, dishes and stores that are not the merchant's", async () => {
      const tiers = await listTiers(crm, menu.merchantId);
      const known = {
        tierIds: new Set(tiers.map((t) => t.id)),
        dishIds: new Set(Object.values(menu.dishes).map((d) => d.id)),
        storeIds: new Set(menu.storeIds),
      };
      const otherTier = (await listTiers(crm, other.merchantId))[0];
      const save = (name: string, rules: object) => saveSegment(crm, menu.merchantId, null, { name, description: null, rules }, at(6), known);
      await expect(save("Tier lain", { tierIds: [otherTier.id] })).rejects.toThrow(/Level/);
      await expect(save("Menu lain", { boughtDishIds: [other.dishes.Croissant.id] })).rejects.toThrow(/Menu/);
      await expect(save("Toko lain", { storeIds: [other.storeIds[0]] })).rejects.toThrow(/Cabang/);
      expect(await save("Pembeli croissant", { boughtDishIds: [menu.dishes.Croissant.id], storeIds: [menu.storeIds[0]], tierIds: [tiers[0].id] })).toBeTruthy();
    });

    it("keeps each snapshot row with its merchant and refuses another merchant's customer", async () => {
      const segmentId = await saveSegment(crm, menu.merchantId, null, { name: "Semua", description: null, rules: {} }, at(6));
      const rows = await crm.selectFrom("crm_segment_members").select(["merchant_id", "customer_id"]).where("segment_id", "=", segmentId).execute();
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.every((r) => r.merchant_id === menu.merchantId)).toBe(true);
      const stranger = (await identifyCustomer(crm, other.merchantId, { phone: "081399999998" }, at(6)))!.customerId;
      await expect(crm.insertInto("crm_segment_members").values({ merchant_id: menu.merchantId, segment_id: segmentId, customer_id: stranger }).execute()).rejects.toThrow(
        /foreign key/,
      );
      await expect(crm.insertInto("crm_segment_members").values({ merchant_id: other.merchantId, segment_id: segmentId, customer_id: stranger }).execute()).rejects.toThrow(
        /foreign key/,
      );
    });
  });

  describe("points", () => {
    it("does not bring back points of a lot that expired while they were held", async () => {
      const customerId = (await identifyCustomer(crm, menu.merchantId, { phone: "081300000088" }, at(10)))!.customerId;
      await markVerified(crm, menu.merchantId, customerId, "phone", at(10), ALWAYS_ON_SALE);
      const now = at(10);
      await inTx(async (trx) => {
        const credit = { merchantId: menu.merchantId, customerId, kind: "bonus" as const, now };
        await creditPoints(trx as never, { ...credit, points: 100, idempotencyKey: "lot-soon", expiresAt: at(10, 5) });
        await creditPoints(trx as never, { ...credit, points: 50, idempotencyKey: "lot-later", expiresAt: at(200) });
      });
      // 120 points: the 100 expiring in five minutes first, then 20 of the later lot.
      await holdPointsForOrder(crm, { merchantId: menu.merchantId, customerId, orderId: crypto.randomUUID(), points: 120, orderSubtotal: 100_000, now });
      expect((await getCustomer(crm, menu.merchantId, customerId, now))?.pointsBalance).toBe(30);

      // Nobody pays; the hold is released after the first lot has expired.
      expect(await releaseExpiredHolds(crm, at(10, 16))).toBe(1);
      expect((await getCustomer(crm, menu.merchantId, customerId, at(10, 16)))?.pointsBalance).toBe(50);
      const ledger = await listLedger(crm, menu.merchantId, customerId);
      expect(ledger.find((e) => e.kind === "expire")).toMatchObject({ points: -100, status: "posted" });
      expect(await ledgerViolations(crm, menu.merchantId)).toEqual([]);
    });

    it("gives all points back when no lot expired during the hold", async () => {
      const customerId = (await identifyCustomer(crm, menu.merchantId, { phone: "081300000089" }, at(10)))!.customerId;
      await markVerified(crm, menu.merchantId, customerId, "phone", at(10), ALWAYS_ON_SALE);
      await inTx((trx) => creditPoints(trx as never, { merchantId: menu.merchantId, customerId, kind: "bonus", points: 150, idempotencyKey: "lot-long", now: at(10), expiresAt: at(200) }));
      await holdPointsForOrder(crm, { merchantId: menu.merchantId, customerId, orderId: crypto.randomUUID(), points: 120, orderSubtotal: 100_000, now: at(10) });
      expect(await releaseExpiredHolds(crm, at(10, 16))).toBe(1);
      expect((await getCustomer(crm, menu.merchantId, customerId, at(10, 16)))?.pointsBalance).toBe(150);
      expect((await listLedger(crm, menu.merchantId, customerId)).some((e) => e.kind === "expire")).toBe(false);
      expect(await ledgerViolations(crm, menu.merchantId)).toEqual([]);
    });
  });
});
