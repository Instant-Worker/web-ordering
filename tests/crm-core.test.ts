import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { sql, type Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { crmDb, toInt, type CrmDb } from "@/server/crm/db";
import { getCustomer, identifyCustomer, listCustomers, markVerified, recordConsent, eraseCustomer } from "@/server/crm/customers";
import { applyOrderSnapshot } from "@/server/crm/orders";
import { expirePoints, holdPointsForOrder, releaseExpiredHolds, adjustPoints, listLedger } from "@/server/crm/points";
import { ensureProgram, listTiers, PROGRAM_DEFAULTS, saveProgram, saveTiers } from "@/server/crm/program";
import { checkVoucher, holdVoucherForOrder, issueVoucher, LIVE_REDEMPTION, saveVoucherProgram, redeemReward, type VoucherProgramInput } from "@/server/crm/vouchers";
import { countSegment, saveSegment, SEGMENT_PRESETS } from "@/server/crm/segments";
import {
  FakeMessageSender,
  campaignReport,
  cancelCampaign,
  dispatchDueMessages,
  inHoldout,
  recordDeliveryStatus,
  renderTemplate,
  runDueCampaigns,
  runScheduledAutomations,
  saveAutomation,
  saveCampaign,
  saveTemplate,
  validateTemplate,
} from "@/server/crm/messaging";
import { computeAffinities, getRecommendations, identifySession, recordBehavior, recordOfferOutcome, saveOfferRule, topSellingDishIds } from "@/server/crm/recommendations";
import { issueMemberToken, redeemMemberToken } from "@/server/crm/members";
import { runCrmMaintenance } from "@/server/crm/maintenance";
import { crmOverview } from "@/server/crm/reports";
import { ALWAYS_ON_SALE, freshDatabase, ledgerViolations, orderSnapshot, seedMerchant, testDatabaseUrl, type Menu } from "./crm-fixtures";
import { scheduleCampaign } from "@/server/crm/send-reach";

vi.mock("server-only", () => ({}));

const day = 86_400_000;
const T0 = new Date("2026-03-02T04:00:00Z"); // 11:00 WIB on a Monday

describe.skipIf(!testDatabaseUrl)("CRM core against PostgreSQL", () => {
  let db: Kysely<DB>;
  let crm: CrmDb;
  let menu: Menu;
  let other: Menu;
  const at = (days: number, hours = 0) => new Date(T0.getTime() + days * day + hours * 3_600_000);
  const customerOf = async (phone: string) => (await identifyCustomer(crm, menu.merchantId, { phone }, T0))!.customerId;
  const profile = (id: string, now = T0) => getCustomer(crm, menu.merchantId, id, now);

  beforeAll(async () => {
    db = await freshDatabase();
    crm = crmDb(db);
    menu = await seedMerchant(db, "nostro");
    other = await seedMerchant(db, "kopi-lain");
  });

  afterAll(async () => {
    await db?.destroy();
  });

  describe("profiles from phone or email", () => {
    it("creates one profile per number however it is typed", async () => {
      const a = await identifyCustomer(crm, menu.merchantId, { phone: "0812-3456-7801", name: "Rani Putri" }, T0);
      const b = await identifyCustomer(crm, menu.merchantId, { phone: "+62 812 3456 7801" }, T0);
      const c = await identifyCustomer(crm, menu.merchantId, { phone: "62812345678 01" }, T0);
      expect(a?.created).toBe(true);
      expect(b).toMatchObject({ customerId: a!.customerId, created: false });
      expect(c?.customerId).toBe(a!.customerId);
      const detail = await profile(a!.customerId);
      expect(detail?.name).toBe("Rani Putri");
      expect(detail?.identities).toEqual([expect.objectContaining({ kind: "phone", value: "+6281234567801" })]);
    });

    it("keeps merchants apart: the same number is a different customer at another merchant", async () => {
      const here = await identifyCustomer(crm, menu.merchantId, { phone: "081234567802" }, T0);
      const there = await identifyCustomer(crm, other.merchantId, { phone: "081234567802" }, T0);
      expect(here!.customerId).not.toBe(there!.customerId);
      expect(await getCustomer(crm, menu.merchantId, there!.customerId)).toBeNull();
    });

    it("ignores contact details that are not a phone or email", async () => {
      expect(await identifyCustomer(crm, menu.merchantId, { phone: "12", email: "bukan-email" }, T0)).toBeNull();
    });

    it("merges two profiles when an order shows the phone of one and the email of the other", async () => {
      const byPhone = await customerOf("081234567803");
      await applyOrderSnapshot(crm, orderSnapshot(menu, { phone: "081234567803", lines: [{ dish: "Kopi Susu", qty: 2 }], at: at(0) }), at(0), { rewardOnSale: ALWAYS_ON_SALE });
      const byEmail = (await identifyCustomer(crm, menu.merchantId, { email: "Dimas@Example.com" }, at(1)))!.customerId;
      await applyOrderSnapshot(crm, orderSnapshot(menu, { email: "dimas@example.com", lines: [{ dish: "Croissant" }], at: at(1) }), at(1), { rewardOnSale: ALWAYS_ON_SALE });
      const merged = await identifyCustomer(crm, menu.merchantId, { phone: "081234567803", email: "dimas@example.com" }, at(2));
      expect(merged?.customerId).toBe(byPhone);
      expect(merged?.mergedIds).toEqual([byEmail]);
      const detail = await profile(byPhone, at(2));
      expect(detail?.orderCount).toBe(2);
      expect(detail?.totalSpent).toBe(56000 + 27000);
      expect(detail?.pointsBalance).toBe(5 + 2);
      expect(detail?.identities.map((i) => i.kind).sort()).toEqual(["email", "phone"]);
      // The old profile resolves to the new one wherever it is still referenced.
      expect((await identifyCustomer(crm, menu.merchantId, { email: "dimas@example.com" }, at(3)))!.customerId).toBe(byPhone);
      expect(await ledgerViolations(crm, menu.merchantId)).toEqual([]);
    });

    it("searches by name, masked phone digits or email", async () => {
      const byName = await listCustomers(crm, menu.merchantId, { search: "rani" });
      expect(byName.items.map((c) => c.name)).toContain("Rani Putri");
      const byPhone = await listCustomers(crm, menu.merchantId, { search: "0812 3456 7803" });
      expect(byPhone.total).toBe(1);
      const byEmail = await listCustomers(crm, menu.merchantId, { search: "DIMAS@example" });
      expect(byEmail.total).toBe(1);
    });
  });

  describe("orders, points and tiers", () => {
    it("earns only when the order is completed, once, however often it is replayed", async () => {
      const snap = orderSnapshot(menu, { phone: "081234567810", lines: [{ dish: "Nasi Ayam Sambal Matah" }, { dish: "Es Teh Lemon" }], status: "placed", at: at(0) });
      const first = await applyOrderSnapshot(crm, snap, at(0), { rewardOnSale: ALWAYS_ON_SALE });
      expect(first).toMatchObject({ pointsDelta: 0, firstOrder: false });
      const done = { ...snap, status: "completed", completedAt: at(0, 1) };
      const second = await applyOrderSnapshot(crm, done, at(0, 1), { rewardOnSale: ALWAYS_ON_SALE });
      expect(second).toMatchObject({ pointsDelta: 6, firstOrder: true });
      for (let i = 0; i < 3; i++) expect((await applyOrderSnapshot(crm, done, at(0, 2), { rewardOnSale: ALWAYS_ON_SALE })).pointsDelta).toBe(0);
      // An older state delivered late does not take points back while the order stays completed.
      const detail = await profile(second.customerId!);
      expect(detail).toMatchObject({ pointsBalance: 6, orderCount: 1, totalSpent: 68000 });
    });

    it("does not create a profile for an unpaid order that expired", async () => {
      const snap = orderSnapshot(menu, { phone: "081234567811", lines: [{ dish: "Americano" }], status: "expired", paymentStatus: "unpaid", at: at(0) });
      expect((await applyOrderSnapshot(crm, snap, at(0), { rewardOnSale: ALWAYS_ON_SALE })).skipped).toBe("not_placed");
      expect((await listCustomers(crm, menu.merchantId, { search: "081234567811" })).total).toBe(0);
    });

    it("takes points back in proportion on a partial refund and all of them on a full refund", async () => {
      const snap = orderSnapshot(menu, { phone: "081234567812", lines: [{ dish: "Rice Bowl Beef Teriyaki", qty: 2 }], at: at(0) }); // 110.000 → 11
      const { customerId } = await applyOrderSnapshot(crm, snap, at(0), { rewardOnSale: ALWAYS_ON_SALE });
      await applyOrderSnapshot(crm, { ...snap, paymentStatus: "partially_refunded", refundedAmount: 55000 }, at(1), { rewardOnSale: ALWAYS_ON_SALE });
      expect((await profile(customerId!))?.pointsBalance).toBe(5);
      await applyOrderSnapshot(crm, { ...snap, status: "refunded", paymentStatus: "refunded", refundedAmount: 110000 }, at(2), { rewardOnSale: ALWAYS_ON_SALE });
      expect(await profile(customerId!)).toMatchObject({ pointsBalance: 0, totalSpent: 0, orderCount: 0 });
      const ledger = await listLedger(crm, menu.merchantId, customerId!);
      expect(ledger.map((e) => [e.kind, e.points])).toEqual([
        ["reverse", -5],
        ["reverse", -6],
        ["earn", 11],
      ]);
    });

    it("credits points to the order's number whether or not it was verified, whatever the WhatsApp switch says (#435)", async () => {
      // The switch decides who may sign in to "Poin saya"; seeing and spending need a code (ADR-067).
      // Collecting points from an order does not, until the owner decides otherwise (#435).
      try {
        // Each switch position with a never-verified number and a number verified before the order.
        let index = 0;
        for (const redeemRequiresVerified of [true, false]) {
          await saveProgram(crm, menu.merchantId, { ...PROGRAM_DEFAULTS, redeemRequiresVerified });
          for (const verified of [false, true]) {
            const phone = `08123456788${index++}`;
            if (verified) await markVerified(crm, menu.merchantId, await customerOf(phone), "phone", at(0), ALWAYS_ON_SALE);
            const result = await applyOrderSnapshot(crm, orderSnapshot(menu, { phone, lines: [{ dish: "Rice Bowl Beef Teriyaki", qty: 2 }], at: at(0) }), at(0), { rewardOnSale: ALWAYS_ON_SALE }); // 110.000 → 11
            expect(result.pointsDelta, `switch ${redeemRequiresVerified}, verified ${verified}`).toBe(11);
            expect((await profile(result.customerId!))?.pointsBalance).toBe(11);
          }
        }
      } finally {
        // Back to the programme's defaults, which the other tests in this file use.
        await saveProgram(crm, menu.merchantId, PROGRAM_DEFAULTS);
      }
    });

    it("records the points a refund could not take back because they were spent, keeping the refund's note (#370, R-STU-16-17)", async () => {
      const snap = orderSnapshot(menu, { phone: "081234567870", lines: [{ dish: "Rice Bowl Beef Teriyaki", qty: 2 }], at: at(0) }); // 110.000 → 11
      const { customerId } = await applyOrderSnapshot(crm, snap, at(0), { rewardOnSale: ALWAYS_ON_SALE });
      // 8 of the 11 points are spent before the refund.
      await adjustPoints(crm, { merchantId: menu.merchantId, customerId: customerId!, points: -8, note: "Dipakai di kasir", membershipId: crypto.randomUUID(), now: at(0, 1) });
      await applyOrderSnapshot(crm, { ...snap, status: "refunded", paymentStatus: "refunded", refundedAmount: 110000 }, at(1), { rewardOnSale: ALWAYS_ON_SALE });
      expect((await profile(customerId!))?.pointsBalance).toBe(0);
      const ledger = await listLedger(crm, menu.merchantId, customerId!);
      expect(ledger[0]).toMatchObject({ kind: "reverse", points: -3, note: "Pesanan dibatalkan atau di-refund. Poin kurang 8; sudah dipakai sebelumnya." });
      expect(await ledgerViolations(crm, menu.merchantId)).toEqual([]);
    });

    it("writes the refund to the points history even when the balance is already 0 (#370, R-STU-16-17)", async () => {
      const snap = orderSnapshot(menu, { phone: "081234567871", lines: [{ dish: "Rice Bowl Beef Teriyaki", qty: 2 }], at: at(0) }); // 110.000 → 11
      const { customerId } = await applyOrderSnapshot(crm, snap, at(0), { rewardOnSale: ALWAYS_ON_SALE });
      await adjustPoints(crm, { merchantId: menu.merchantId, customerId: customerId!, points: -11, note: "Dipakai di kasir", membershipId: crypto.randomUUID(), now: at(0, 1) });
      // A partial refund first, then the rest: each is a row in the history, though nothing is left to take.
      await applyOrderSnapshot(crm, { ...snap, paymentStatus: "partially_refunded", refundedAmount: 55000 }, at(1), { rewardOnSale: ALWAYS_ON_SALE });
      await applyOrderSnapshot(crm, { ...snap, status: "refunded", paymentStatus: "refunded", refundedAmount: 110000 }, at(2), { rewardOnSale: ALWAYS_ON_SALE });
      // The same snapshot again changes nothing: the rows are idempotent.
      await applyOrderSnapshot(crm, { ...snap, status: "refunded", paymentStatus: "refunded", refundedAmount: 110000 }, at(3), { rewardOnSale: ALWAYS_ON_SALE });
      expect((await profile(customerId!))?.pointsBalance).toBe(0);
      const ledger = await listLedger(crm, menu.merchantId, customerId!);
      expect(ledger.map((e) => [e.kind, e.points, e.note])).toEqual([
        ["reverse", 0, "Pesanan dibatalkan atau di-refund. Poin kurang 5; sudah dipakai sebelumnya."],
        ["reverse", 0, "Sebagian pesanan di-refund. Poin kurang 6; sudah dipakai sebelumnya."],
        ["adjust", -11, "Dipakai di kasir"],
        ["earn", 11, null],
      ]);
      expect(await ledgerViolations(crm, menu.merchantId)).toEqual([]);
    });

    it("moves a customer up a tier when spend in the window passes the threshold, then earns faster", async () => {
      const phone = "081234567813";
      let last = null;
      for (let i = 0; i < 18; i++) {
        last = await applyOrderSnapshot(crm, orderSnapshot(menu, { phone, lines: [{ dish: "Rice Bowl Beef Teriyaki" }], at: at(i) }), at(i), { rewardOnSale: ALWAYS_ON_SALE });
      }
      const customerId = last!.customerId!;
      const tiers = await listTiers(crm, menu.merchantId);
      let detail = await profile(customerId, at(18));
      expect(detail?.totalSpent).toBe(990000);
      expect(detail?.tier?.name).toBe("Pelanggan");
      const upgrade = await applyOrderSnapshot(crm, orderSnapshot(menu, { phone, lines: [{ dish: "Rice Bowl Beef Teriyaki" }], at: at(18) }), at(18), { rewardOnSale: ALWAYS_ON_SALE });
      expect(upgrade.tierChanges).toEqual([expect.objectContaining({ customerId, toTierId: tiers[1].id, upgraded: true })]);
      detail = await profile(customerId, at(18));
      expect(detail?.tier?.name).toBe("Silver");
      expect(detail?.nextTier?.name).toBe("Gold");
      // The next order earns 1.25x: 55.000 → 5.5 → 6 points (rounded down to whole points, 6.875 → 6).
      const faster = await applyOrderSnapshot(crm, orderSnapshot(menu, { phone, lines: [{ dish: "Rice Bowl Beef Teriyaki" }], at: at(19) }), at(19), { rewardOnSale: ALWAYS_ON_SALE });
      expect(faster.pointsDelta).toBe(6);
      // A year later the old orders leave the window and the customer drops back.
      const { reevaluateAllTiers } = await import("@/server/crm/program");
      const changes = await reevaluateAllTiers(crm, menu.merchantId, at(19 + 366), "expiry");
      expect(changes.find((c) => c.customerId === customerId)).toMatchObject({ toTierId: tiers[0].id, upgraded: false });
    });

    it("re-ranks customers when the merchant edits the tiers", async () => {
      const tiers = await listTiers(crm, menu.merchantId);
      await saveTiers(
        crm,
        menu.merchantId,
        tiers.map((t) => ({ id: t.id, name: t.name, minSpend: t.rank === 1 ? 50_000 : t.minSpend, earnMultiplier: t.earnMultiplier, benefits: null, color: t.color })),
      );
      const silver = (await listTiers(crm, menu.merchantId))[1];
      const r = await listCustomers(crm, menu.merchantId, { tierId: silver.id, pageSize: 100 });
      expect(r.total).toBeGreaterThan(1);
      await saveTiers(
        crm,
        menu.merchantId,
        tiers.map((t) => ({ id: t.id, name: t.name, minSpend: t.minSpend, earnMultiplier: t.earnMultiplier, benefits: null, color: t.color })),
      );
    });

    it("rejects tiers that make no sense", async () => {
      const tiers = await listTiers(crm, menu.merchantId);
      await expect(
        saveTiers(crm, menu.merchantId, tiers.map((t) => ({ id: t.id, name: t.name, minSpend: 5000, earnMultiplier: 1, benefits: null, color: t.color }))),
      ).rejects.toThrow();
    });
  });

  describe("paying with points", () => {
    let customerId: string;
    const phone = "081234567820";

    beforeAll(async () => {
      for (let i = 0; i < 5; i++) {
        await applyOrderSnapshot(crm, orderSnapshot(menu, { phone, lines: [{ dish: "Rice Bowl Beef Teriyaki", qty: 4 }], at: at(i) }), at(i), { rewardOnSale: ALWAYS_ON_SALE }); // 22 each
      }
      customerId = await customerOf(phone);
    });

    it("needs a verified number", async () => {
      await expect(holdPointsForOrder(crm, { merchantId: menu.merchantId, customerId, orderId: crypto.randomUUID(), points: 100, orderSubtotal: 100000, now: at(6) })).rejects.toThrow(
        /Verifikasi/,
      );
      await markVerified(crm, menu.merchantId, customerId, "phone", at(6), ALWAYS_ON_SALE);
    });

    it("holds, then commits when the order is paid, and gives points back when it is cancelled", async () => {
      const orderId = crypto.randomUUID();
      const hold = await holdPointsForOrder(crm, { merchantId: menu.merchantId, customerId, orderId, points: 100, orderSubtotal: 56000, now: at(6) });
      expect(hold).toMatchObject({ points: 100, discount: 10000 });
      expect((await profile(customerId, at(6)))?.pointsBalance).toBe(10);
      // Paid: the hold becomes final and the order itself earns on the amount paid. The customer is
      // Silver by now (1.1 million spent), so 46.000 earns 4.6 x 1.25 = 5 points.
      expect((await profile(customerId, at(6)))?.tier?.name).toBe("Silver");
      const snap = orderSnapshot(menu, { orderId, phone, lines: [{ dish: "Kopi Susu", qty: 2 }], discount: 10000, at: at(6) });
      await applyOrderSnapshot(crm, snap, at(6), { rewardOnSale: ALWAYS_ON_SALE });
      expect((await profile(customerId, at(6)))?.pointsBalance).toBe(10 + 5);
      // Cancelled afterwards: the 100 points come back, the order's own 5 go.
      await applyOrderSnapshot(crm, { ...snap, status: "cancelled", completedAt: null }, at(7), { rewardOnSale: ALWAYS_ON_SALE });
      expect((await profile(customerId, at(7)))?.pointsBalance).toBe(110);
      // The returned points keep the expiry of the newest points spent, not a fresh year.
      const restored = await crm.selectFrom("crm_point_transactions as t").innerJoin("crm_point_lots as l", "l.earn_transaction_id", "t.id").select("l.expires_at").where("t.reference", "=", orderId).where("t.kind", "=", "restore").executeTakeFirstOrThrow();
      expect(restored.expires_at.toISOString()).toBe("2027-03-06T04:00:00.000Z");
      expect(await ledgerViolations(crm, menu.merchantId)).toEqual([]);
    });

    it("refuses more than half the order and less than the minimum", async () => {
      await expect(holdPointsForOrder(crm, { merchantId: menu.merchantId, customerId, orderId: crypto.randomUUID(), points: 50, orderSubtotal: 100000, now: at(7) })).rejects.toThrow(/Minimal/);
      await expect(holdPointsForOrder(crm, { merchantId: menu.merchantId, customerId, orderId: crypto.randomUUID(), points: 110, orderSubtotal: 20000, now: at(7) })).rejects.toThrow(/Maksimal/);
    });

    it("releases a hold nobody paid for after 15 minutes", async () => {
      await holdPointsForOrder(crm, { merchantId: menu.merchantId, customerId, orderId: crypto.randomUUID(), points: 100, orderSubtotal: 60000, now: at(8) });
      expect((await profile(customerId, at(8)))?.pointsBalance).toBe(10);
      expect(await releaseExpiredHolds(crm, new Date(at(8).getTime() + 14 * 60_000))).toBe(0);
      expect(await releaseExpiredHolds(crm, new Date(at(8).getTime() + 16 * 60_000))).toBe(1);
      expect((await profile(customerId, at(8)))?.pointsBalance).toBe(110);
    });

    it("never lets two holds spend the same points", async () => {
      const results = await Promise.allSettled(
        [1, 2, 3].map(() => holdPointsForOrder(crm, { merchantId: menu.merchantId, customerId, orderId: crypto.randomUUID(), points: 100, orderSubtotal: 60000, now: at(9) })),
      );
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      await releaseExpiredHolds(crm, at(10));
      expect((await profile(customerId, at(10)))?.pointsBalance).toBe(110);
    });

    it("expires points a year after they were earned, oldest first", async () => {
      const program = await ensureProgram(crm, menu.merchantId);
      expect(program.pointsExpiryMonths).toBe(12);
      const before = (await profile(customerId, at(10)))!;
      expect(before.nextExpiry?.points).toBeGreaterThan(0);
      const expired = await expirePoints(crm, at(370));
      expect(expired).toBeGreaterThan(0);
      expect((await profile(customerId, at(370)))?.pointsBalance).toBe(0);
      expect(await ledgerViolations(crm, menu.merchantId)).toEqual([]);
    });

    it("lets staff adjust with a reason, and never below zero", async () => {
      const membershipId = crypto.randomUUID();
      await expect(adjustPoints(crm, { merchantId: menu.merchantId, customerId, points: 50, note: " ", membershipId, now: at(371) })).rejects.toThrow(/alasan/);
      await adjustPoints(crm, { merchantId: menu.merchantId, customerId, points: 50, note: "Kompensasi pesanan telat", membershipId, now: at(371) });
      await expect(adjustPoints(crm, { merchantId: menu.merchantId, customerId, points: -80, note: "Koreksi", membershipId, now: at(371) })).rejects.toThrow(/tidak cukup/);
      expect((await profile(customerId, at(371)))?.pointsBalance).toBe(50);
    });
  });

  describe("vouchers", () => {
    const base: VoucherProgramInput = {
      name: "Diskon Rp25.000",
      discountType: "amount",
      value: 25000,
      maxDiscount: null,
      minSpend: 100000,
      freeDishId: null,
      storeIds: null,
      channels: null,
      sharedCode: null,
      validDays: 14,
      startsAt: null,
      endsAt: null,
      usageLimit: null,
      perCustomerLimit: 1,
      pointsCost: null,
      minTierRank: 0,
      isActive: true,
    };
    let customerId: string;
    const phone = "081234567830";

    beforeAll(async () => {
      await applyOrderSnapshot(crm, orderSnapshot(menu, { phone, lines: [{ dish: "Kopi Susu" }], at: at(0) }), at(0), { rewardOnSale: ALWAYS_ON_SALE });
      customerId = await customerOf(phone);
    });

    it("checks minimum spend and store before giving a discount, and a code works once", async () => {
      const programId = await saveVoucherProgram(crm, menu.merchantId, null, { ...base, storeIds: [menu.storeIds[0]] });
      const voucher = await db.transaction().execute((trx) =>
        issueVoucher(crmDb(trx) as never, { merchantId: menu.merchantId, programId, customerId, reason: "welcome", now: at(1) }),
      );
      const ctx = { merchantId: menu.merchantId, code: voucher.code.toLowerCase(), customerId, storeId: menu.storeIds[0], channel: "dine_in", lines: [], now: at(2) };
      expect(await checkVoucher(crm, { ...ctx, subtotal: 80000 })).toMatchObject({ ok: false, code: "min_spend" });
      expect(await checkVoucher(crm, { ...ctx, subtotal: 120000, storeId: menu.storeIds[1] })).toMatchObject({ ok: false });
      expect(await checkVoucher(crm, { ...ctx, subtotal: 120000 })).toMatchObject({ ok: true, discount: 25000 });
      expect(await checkVoucher(crm, { ...ctx, subtotal: 120000, customerId: null })).toMatchObject({ ok: false });

      const orderId = crypto.randomUUID();
      expect(await holdVoucherForOrder(crm, { ...ctx, holdUntil: null, subtotal: 120000, orderId })).toMatchObject({ ok: true });
      await applyOrderSnapshot(
        crm,
        orderSnapshot(menu, { orderId, phone, lines: [{ dish: "Rice Bowl Beef Teriyaki" }, { dish: "Nasi Ayam Sambal Matah" }, { dish: "Es Teh Lemon" }], discount: 25000, at: at(2) }),
        at(2), { rewardOnSale: ALWAYS_ON_SALE }
      );
      expect(await checkVoucher(crm, { ...ctx, subtotal: 120000, now: at(3) })).toMatchObject({ ok: false });
    });

    it("gives the voucher back when the order that used it is cancelled", async () => {
      const programId = await saveVoucherProgram(crm, menu.merchantId, null, { ...base, name: "Maaf ya", minSpend: 0, value: 10000 });
      const voucher = await db.transaction().execute((trx) =>
        issueVoucher(crmDb(trx) as never, { merchantId: menu.merchantId, programId, customerId, reason: "apology", now: at(3) }),
      );
      const ctx = { merchantId: menu.merchantId, code: voucher.code, customerId, storeId: menu.storeIds[0], channel: "dine_in", lines: [], subtotal: 30000, now: at(3) };
      const orderId = crypto.randomUUID();
      await holdVoucherForOrder(crm, { ...ctx, holdUntil: null, orderId });
      const snap = orderSnapshot(menu, { orderId, phone, lines: [{ dish: "Kopi Susu" }], discount: 10000, at: at(3) });
      await applyOrderSnapshot(crm, snap, at(3), { rewardOnSale: ALWAYS_ON_SALE });
      expect(await checkVoucher(crm, { ...ctx, now: at(4) })).toMatchObject({ ok: false });
      await applyOrderSnapshot(crm, { ...snap, status: "cancelled", completedAt: null }, at(4), { rewardOnSale: ALWAYS_ON_SALE });
      expect(await checkVoucher(crm, { ...ctx, now: at(4) })).toMatchObject({ ok: true, discount: 10000 });
    });

    it("refuses a personal voucher another order is holding, and never throws on the second hold (#145)", async () => {
      const programId = await saveVoucherProgram(crm, menu.merchantId, null, { ...base, name: "Ditahan", minSpend: 0, value: 10000 });
      const voucher = await db.transaction().execute((trx) =>
        issueVoucher(crmDb(trx) as never, { merchantId: menu.merchantId, programId, customerId, reason: "manual", now: at(4) }),
      );
      const ctx = { merchantId: menu.merchantId, code: voucher.code, customerId, storeId: menu.storeIds[0], channel: "takeaway", lines: [], subtotal: 30000, now: at(4) };
      const first = crypto.randomUUID();
      expect(await holdVoucherForOrder(crm, { ...ctx, holdUntil: null, orderId: first })).toMatchObject({ ok: true, discount: 10000 });
      // The voucher row is still active while the first order waits for its payment.
      const row = await db.selectFrom("crm_vouchers").select("status").where("id", "=", voucher.id).executeTakeFirstOrThrow();
      expect(row.status).toBe("active");

      // A second checkout must not be quoted the discount, and its hold is refused rather than a 23505.
      expect(await checkVoucher(crm, ctx)).toMatchObject({ ok: false, code: "held" });
      expect(await holdVoucherForOrder(crm, { ...ctx, holdUntil: null, orderId: crypto.randomUUID() })).toMatchObject({ ok: false, code: "held" });
      // The order that holds it still passes its own re-check at payment.
      expect(await checkVoucher(crm, { ...ctx, orderId: first })).toMatchObject({ ok: true, discount: 10000 });

      // Once the hold is given up, the voucher can be used again.
      await db.updateTable("crm_voucher_redemptions").set({ status: "released", hold_expires_at: null }).where("source_order_id", "=", first).execute();
      expect(await checkVoucher(crm, ctx)).toMatchObject({ ok: true, discount: 10000 });
    });

    it("keeps the held-voucher check on the same predicate as the index it mirrors (#271 review)", async () => {
      // checkVoucher filters by LIVE_REDEMPTION; the index must be built from the same predicate. A change
      // to either side (the constant or a migration) fails here, so the check cannot allow what the
      // insert refuses and bring the guest's 500 back.
      const { column, op, value } = LIVE_REDEMPTION;
      const index = await sql<{ indexdef: string }>`SELECT indexdef FROM pg_indexes WHERE indexname = 'crm_voucher_redemptions_voucher_uq'`.execute(db);
      expect(index.rows.map((r) => r.indexdef)).toEqual([
        `CREATE UNIQUE INDEX crm_voucher_redemptions_voucher_uq ON public.crm_voucher_redemptions USING btree (voucher_id) WHERE ((voucher_id IS NOT NULL) AND (${column} ${op} '${value}'::text))`,
      ]);
    });

    it("caps a shared code at its quota even under a rush", async () => {
      const programId = await saveVoucherProgram(crm, menu.merchantId, null, {
        ...base,
        name: "Grand opening",
        sharedCode: "BUKABARU",
        minSpend: 0,
        discountType: "percent",
        value: 20,
        maxDiscount: 15000,
        usageLimit: 3,
      });
      expect(programId).toBeTruthy();
      const holds = await Promise.all(
        Array.from({ length: 8 }, (_, i) =>
          identifyCustomer(crm, menu.merchantId, { phone: `08129000${String(i).padStart(4, "0")}` }, at(5)).then((c) =>
            holdVoucherForOrder(crm, {
              holdUntil: null,
              merchantId: menu.merchantId,
              code: "bukabaru",
              customerId: c!.customerId,
              storeId: menu.storeIds[0],
              channel: "dine_in",
              lines: [],
              subtotal: 100000,
              orderId: crypto.randomUUID(),
              now: at(5),
            }),
          ),
        ),
      );
      expect(holds.filter((h) => h.ok)).toHaveLength(3);
      expect(holds.find((h) => h.ok)).toMatchObject({ discount: 15000 });
    });

    it("trades points for a reward voucher", async () => {
      const programId = await saveVoucherProgram(crm, menu.merchantId, null, { ...base, name: "Gratis Croissant", discountType: "free_dish", value: 0, freeDishId: menu.dishes.Croissant.id, minSpend: 0, pointsCost: 5, perCustomerLimit: 3 });
      await markVerified(crm, menu.merchantId, customerId, "phone", at(5), ALWAYS_ON_SALE);
      const before = (await profile(customerId, at(5)))!.pointsBalance;
      const reward = await redeemReward(crm, { merchantId: menu.merchantId, customerId, programId, now: at(5) });
      expect(reward.pointsSpent).toBe(5);
      expect((await profile(customerId, at(5)))!.pointsBalance).toBe(before - 5);
      const check = await checkVoucher(crm, {
        merchantId: menu.merchantId,
        code: reward.code,
        customerId,
        storeId: menu.storeIds[0],
        channel: "dine_in",
        subtotal: 55000,
        lines: [{ dishId: menu.dishes.Croissant.id, qty: 1, lineTotal: 27000, optionIds: [] }],
        now: at(5),
      });
      expect(check).toMatchObject({ ok: true, discount: 27000 });
    });
  });

  describe("messages, campaigns and automations", () => {
    it("renders templates and refuses unknown variables", () => {
      expect(renderTemplate("Halo {{nama}}, poinmu {{ poin }}. {{kode_voucher}}", { nama: "Rani", poin: "1.200" })).toBe("Halo Rani, poinmu 1.200.");
      // Without a voucher its code is taken out, not left as an empty gap (#584).
      expect(() => validateTemplate({ name: "x", channel: "whatsapp", purpose: "marketing", subject: null, body: "Hai {{alamat}}", providerTemplateName: null })).toThrow(/alamat/);
      expect(() => validateTemplate({ name: "x", channel: "email", purpose: "marketing", subject: null, body: "Hai", providerTemplateName: null })).toThrow(/subjek/);
    });

    it("splits the holdout group the same way every time", () => {
      const ids = Array.from({ length: 2000 }, () => crypto.randomUUID());
      const held = ids.filter((id) => inHoldout("c1", id, 10)).length;
      expect(held).toBeGreaterThan(140);
      expect(held).toBeLessThan(260);
      expect(ids.map((id) => inHoldout("c1", id, 10))).toEqual(ids.map((id) => inHoldout("c1", id, 10)));
    });

    it("sends a campaign only to customers who agreed, holds back a control group, never twice, and reports lift", async () => {
      const merchant = await seedMerchant(db, "kampanye");
      const c = crmDb(db);
      const customers: string[] = [];
      for (let i = 0; i < 60; i++) {
        const phone = `08133300${String(i).padStart(4, "0")}`;
        const r = await applyOrderSnapshot(c, orderSnapshot(merchant, { phone, name: `Pelanggan ${i}`, lines: [{ dish: "Kopi Susu" }], at: at(0) }), at(0), { rewardOnSale: ALWAYS_ON_SALE });
        customers.push(r.customerId!);
        if (i % 4 !== 0) await recordConsent(c, merchant.merchantId, r.customerId!, "whatsapp", true, "checkout", null, at(0));
      }
      const segmentId = await saveSegment(c, merchant.merchantId, null, { name: "Semua", description: null, rules: { minOrders: 1 } }, at(1));
      const templateId = await saveTemplate(c, merchant.merchantId, null, {
        name: "Promo",
        channel: "whatsapp",
        purpose: "marketing",
        subject: null,
        body: "Halo {{nama}}! Pakai {{kode_voucher}} untuk potongan {{nilai_voucher}} sampai {{berlaku_sampai}}.",
        providerTemplateName: "promo_v1",
      });
      const voucherProgramId = await saveVoucherProgram(c, merchant.merchantId, null, {
        name: "Promo 15rb",
        discountType: "amount",
        value: 15000,
        maxDiscount: null,
        minSpend: 50000,
        freeDishId: null,
        storeIds: null,
        channels: null,
        sharedCode: null,
        validDays: 7,
        startsAt: null,
        endsAt: null,
        usageLimit: null,
        perCustomerLimit: 1,
        pointsCost: null,
        minTierRank: 0,
        isActive: true,
      });
      const campaignId = await saveCampaign(c, merchant.merchantId, null, { name: "Promo Maret", segmentId, templateId, voucherProgramId, holdoutPercent: 20, attributionDays: 7 });
      await scheduleCampaign(c, merchant.merchantId, campaignId, at(2), at(1));
      expect((await runDueCampaigns(c, at(1))).campaigns).toBe(0);
      const run = await runDueCampaigns(c, at(2));
      expect(run.campaigns).toBe(1);
      expect((await runDueCampaigns(c, at(2, 1))).queued).toBe(0);

      const messages = await c.selectFrom("crm_messages").select(["customer_id", "status", "suppressed_reason", "body", "voucher_id"]).where("campaign_id", "=", campaignId).execute();
      expect(messages).toHaveLength(60);
      const noConsent = messages.filter((m) => m.status === "suppressed");
      expect(noConsent).toHaveLength(15);
      expect(noConsent.every((m) => m.suppressed_reason === "no_consent" && !m.voucher_id)).toBe(true);
      const holdout = messages.filter((m) => m.status === "holdout");
      const queued = messages.filter((m) => m.status === "queued");
      expect(holdout.length + queued.length).toBe(45);
      expect(holdout.every((m) => !m.voucher_id && !m.body)).toBe(true);
      expect(queued[0].body).toMatch(/^Halo Pelanggan! Pakai [A-Z0-9]{4}-[A-Z0-9]{4} untuk potongan Rp\s?15\.000 sampai \d+ Maret 2026\.$/);

      const sender = new FakeMessageSender();
      sender.failNext = 1;
      const first = await dispatchDueMessages(c, sender, at(2));
      expect(first.sent).toBe(queued.length - 1);
      const retry = await dispatchDueMessages(c, sender, at(2, 1));
      expect(retry.sent).toBe(1);
      expect(sender.sent).toHaveLength(queued.length);
      expect(new Set(sender.sent.map((m) => m.to)).size).toBe(queued.length);

      const msg = sender.sent[0];
      expect(await recordDeliveryStatus(c, { channel: "whatsapp", providerMessageId: `fake-${msg.id}`, status: "read" })).toBe(true);
      expect(await recordDeliveryStatus(c, { channel: "whatsapp", providerMessageId: `fake-${msg.id}`, status: "delivered" })).toBe(false);

      // Half the messaged customers come back within the week; a quarter of the control group does.
      const queuedIds = queued.map((m) => m.customer_id);
      const holdoutIds = holdout.map((m) => m.customer_id);
      const phoneOf = async (id: string) =>
        (await c.selectFrom("crm_identities").select("value").where("customer_id", "=", id).executeTakeFirstOrThrow()).value;
      for (const id of queuedIds.slice(0, Math.floor(queuedIds.length / 2))) {
        await applyOrderSnapshot(c, orderSnapshot(merchant, { phone: await phoneOf(id), lines: [{ dish: "Rice Bowl Beef Teriyaki" }], at: at(4) }), at(4), { rewardOnSale: ALWAYS_ON_SALE });
      }
      for (const id of holdoutIds.slice(0, Math.floor(holdoutIds.length / 4))) {
        await applyOrderSnapshot(c, orderSnapshot(merchant, { phone: await phoneOf(id), lines: [{ dish: "Rice Bowl Beef Teriyaki" }], at: at(4) }), at(4), { rewardOnSale: ALWAYS_ON_SALE });
      }
      // An order after the window does not count.
      await applyOrderSnapshot(c, orderSnapshot(merchant, { phone: await phoneOf(queuedIds.at(-1)!), lines: [{ dish: "Kopi Susu" }], at: at(20) }), at(20), { rewardOnSale: ALWAYS_ON_SALE });
      const report = (await campaignReport(c, merchant.merchantId, campaignId))!;
      expect(report.treated).toMatchObject({ customers: queuedIds.length, converted: Math.floor(queuedIds.length / 2), revenue: Math.floor(queuedIds.length / 2) * 55000 });
      expect(report.holdout).toMatchObject({ customers: holdoutIds.length, converted: Math.floor(holdoutIds.length / 4) });
      expect(report.liftPoints).toBeGreaterThan(0);
      expect(report.vouchersIssued).toBe(queuedIds.length);
      expect(report.cost).toBe(queuedIds.length * 350);
    });

    it("fires automations once per occasion and respects the cooldown", async () => {
      const merchant = await seedMerchant(db, "otomasi");
      const c = crmDb(db);
      const template = (body: string, purpose: "transactional" | "marketing" = "marketing") =>
        saveTemplate(c, merchant.merchantId, null, { name: body.slice(0, 20), channel: "whatsapp", purpose, subject: null, body, providerTemplateName: null });
      const welcome = await saveAutomation(c, merchant.merchantId, null, { name: "Terima kasih", trigger: "first_order", days: 0, templateId: await template("Terima kasih {{nama}}", "transactional"), voucherProgramId: null, cooldownDays: 0, isActive: true });
      const birthday = await saveAutomation(c, merchant.merchantId, null, { name: "Ultah", trigger: "birthday", days: 0, templateId: await template("Selamat ulang tahun {{nama}}"), voucherProgramId: null, cooldownDays: 300, isActive: true });
      const winback = await saveAutomation(c, merchant.merchantId, null, { name: "Kangen", trigger: "inactive", days: 30, templateId: await template("Kami kangen {{nama}}"), voucherProgramId: null, cooldownDays: 45, isActive: true });
      const expiring = await saveAutomation(c, merchant.merchantId, null, { name: "Poin hangus", trigger: "points_expiring", days: 14, templateId: await template("{{poin_hangus}} poin hangus {{berlaku_sampai}}", "transactional"), voucherProgramId: null, cooldownDays: 0, isActive: true });
      // 0 days is no answer for a "days" trigger; the message names the range instead of asking again (#504).
      await expect(
        saveAutomation(c, merchant.merchantId, null, { name: "Nol hari", trigger: "inactive", days: 0, templateId: await template("Kami kangen {{nama}}"), voucherProgramId: null, cooldownDays: 0, isActive: true }),
      ).rejects.toThrow("isi 1 sampai 365 hari");
      const tierUp = await saveAutomation(c, merchant.merchantId, null, { name: "Naik tier", trigger: "tier_upgraded", days: 0, templateId: await template("Selamat, kamu {{tier}}!", "transactional"), voucherProgramId: null, cooldownDays: 0, isActive: true });

      const phone = "081344400001";
      const first = await applyOrderSnapshot(c, orderSnapshot(merchant, { phone, name: "Sari", identifiedBy: "phone_otp", lines: [{ dish: "Rice Bowl Beef Teriyaki", qty: 20 }], at: at(0) }), at(0), { rewardOnSale: ALWAYS_ON_SALE });
      const id = first.customerId!;
      await recordConsent(c, merchant.merchantId, id, "whatsapp", true, "checkout", null, at(0));
      await c.updateTable("crm_customers").set({ birth_date: "1995-03-20" }).where("id", "=", id).execute();
      await applyOrderSnapshot(c, orderSnapshot(merchant, { phone, identifiedBy: "phone_otp", lines: [{ dish: "Kopi Susu" }], at: at(1) }), at(1), { rewardOnSale: ALWAYS_ON_SALE });
      const byAutomation = async (automationId: string) =>
        c.selectFrom("crm_messages").select(["status", "body", "suppressed_reason"]).where("automation_id", "=", automationId).execute();
      expect(await byAutomation(welcome)).toEqual([expect.objectContaining({ status: "queued", body: "Terima kasih Sari" })]);
      expect(await byAutomation(tierUp)).toEqual([expect.objectContaining({ status: "queued", body: "Selamat, kamu Silver!" })]);

      // 2026-03-20 03:00 UTC is 10:00 WIB on the birthday.
      const birthdayMorning = new Date("2026-03-20T03:00:00Z");
      await runScheduledAutomations(c, new Date("2026-03-19T03:00:00Z"));
      expect(await byAutomation(birthday)).toHaveLength(0);
      await runScheduledAutomations(c, birthdayMorning);
      await runScheduledAutomations(c, new Date(birthdayMorning.getTime() + 3_600_000));
      expect(await byAutomation(birthday)).toEqual([expect.objectContaining({ status: "queued", body: "Selamat ulang tahun Sari" })]);

      // Last order on day 1: nothing at day 30, one reminder from day 31, and no repeat.
      await runScheduledAutomations(c, at(30));
      expect(await byAutomation(winback)).toHaveLength(0);
      await runScheduledAutomations(c, at(32));
      await runScheduledAutomations(c, at(40));
      expect(await byAutomation(winback)).toHaveLength(1);
      // A new order and a new lapse inside the 45-day cooldown: still only one.
      await applyOrderSnapshot(c, orderSnapshot(merchant, { phone, identifiedBy: "phone_otp", lines: [{ dish: "Kopi Susu" }], at: at(41) }), at(41), { rewardOnSale: ALWAYS_ON_SALE });
      await runScheduledAutomations(c, at(73));
      expect(await byAutomation(winback)).toHaveLength(1);
      await runScheduledAutomations(c, at(90));
      expect(await byAutomation(winback)).toHaveLength(2);

      // Points from day 0 expire on day 365; a reminder goes 14 days before.
      await runScheduledAutomations(c, at(340));
      expect((await byAutomation(expiring)).filter((m) => m.status === "queued")).toHaveLength(0);
      await runScheduledAutomations(c, at(352));
      const reminder = await byAutomation(expiring);
      expect(reminder).toHaveLength(1);
      // 110 points from day 0 (expiring 2 March 2027) and 3 from day 1 fall inside the 14 days.
      expect(reminder[0].body).toBe("113 poin hangus 2 Maret 2027");
    });
  });

  describe("recommendations", () => {
    it("learns what goes together and what each customer likes, and suggests only what is on sale", async () => {
      const merchant = await seedMerchant(db, "rekomendasi");
      const c = crmDb(db);
      const d = merchant.dishes;
      // 40 customers; most pair Kopi Susu with Croissant, rice bowls with Es Teh Lemon.
      for (let i = 0; i < 40; i++) {
        const phone = `08135550${String(i).padStart(4, "0")}`;
        for (let k = 0; k < 3; k++) {
          const lines = i % 2 === 0 ? [{ dish: "Kopi Susu", large: i % 4 === 0 }, { dish: "Croissant" }] : [{ dish: "Rice Bowl Beef Teriyaki" }, { dish: "Es Teh Lemon" }];
          if (i % 5 === 0) lines.push({ dish: "Kentang Goreng" });
          await applyOrderSnapshot(c, orderSnapshot(merchant, { phone, lines, at: at(k * 7 + (i % 7)) }), at(k * 7 + (i % 7)), { rewardOnSale: ALWAYS_ON_SALE });
        }
      }
      const scores = await computeAffinities(c, merchant.merchantId, at(30));
      expect(scores.pairRows).toBeGreaterThan(0);
      const catalog = Object.entries(d).map(([name, dish]) => ({ id: dish.id, name, price: dish.price, categoryIds: [dish.categoryId], imageUrl: null, available: true }));
      const cart = [{ dishId: d["Kopi Susu"].id, qty: 1, lineTotal: 28000, optionIds: [merchant.sizeOptions.regular] }];

      const pairing = await getRecommendations(c, { merchantId: merchant.merchantId, storeId: merchant.storeIds[0], source: "qr_table", placement: "cart", catalog, cart, now: at(30) });
      expect(pairing[0]).toMatchObject({ recoSource: "pairing", dishId: d.Croissant.id, headline: "Sering dipesan bareng Kopi Susu" });
      expect(pairing.some((r) => r.dishId === d["Kopi Susu"].id)).toBe(false);

      // Sold out: never suggested.
      const soldOut = catalog.map((x) => (x.id === d.Croissant.id ? { ...x, available: false } : x));
      const withoutCroissant = await getRecommendations(c, { merchantId: merchant.merchantId, storeId: merchant.storeIds[0], source: "qr_table", placement: "cart", catalog: soldOut, cart, now: at(30) });
      expect(withoutCroissant.some((r) => r.dishId === d.Croissant.id)).toBe(false);

      // A rice-bowl regular sees their usual first when their cart is empty.
      const regular = (await identifyCustomer(c, merchant.merchantId, { phone: "081355500001" }, at(30)))!.customerId;
      const habit = await getRecommendations(c, { merchantId: merchant.merchantId, storeId: merchant.storeIds[0], source: "qr_table", placement: "cart", catalog, cart: [], customerId: regular, now: at(30) });
      expect(habit[0]).toMatchObject({ recoSource: "habit", headline: "Favorit kamu" });
      expect([d["Rice Bowl Beef Teriyaki"].id, d["Es Teh Lemon"].id]).toContain(habit[0].dishId);

      // The merchant's rules come first: an upsize on Kopi Susu, only at the kiosk.
      const known = { dishIds: new Set(catalog.map((x) => x.id)), categoryIds: new Set(catalog.flatMap((x) => x.categoryIds)), optionIds: new Set([merchant.sizeOptions.large, merchant.sizeOptions.regular]) };
      const ruleId = await saveOfferRule(
        c,
        merchant.merchantId,
        null,
        {
          name: "Upsize kopi",
          offerType: "upsize",
          triggerDishId: d["Kopi Susu"].id,
          triggerCategoryId: null,
          minCartTotal: 0,
          offerDishId: d["Kopi Susu"].id,
          offerOptionId: merchant.sizeOptions.large,
          headline: "Jadikan Large, tambah Rp6.000",
          specialPrice: null,
          placements: ["cart", "kiosk_upsell"],
          sources: ["kiosk"],
          priority: 10,
          isActive: true,
        },
        known,
      );
      const qr = await getRecommendations(c, { merchantId: merchant.merchantId, storeId: merchant.storeIds[0], source: "qr_table", placement: "cart", catalog, cart, now: at(30) });
      expect(qr.some((r) => r.offerRuleId === ruleId)).toBe(false);
      const kiosk = await getRecommendations(c, { merchantId: merchant.merchantId, storeId: merchant.storeIds[0], source: "kiosk", placement: "kiosk_upsell", catalog, cart, now: at(30) });
      expect(kiosk[0]).toMatchObject({ recoSource: "rule", offerType: "upsize", optionId: merchant.sizeOptions.large });
      // Already large: the upsize is not offered again.
      const large = await getRecommendations(c, { merchantId: merchant.merchantId, storeId: merchant.storeIds[0], source: "kiosk", placement: "kiosk_upsell", catalog, cart: [{ ...cart[0], optionIds: [merchant.sizeOptions.large] }], now: at(30) });
      expect(large.some((r) => r.offerRuleId === ruleId)).toBe(false);

      // Outcomes: tapped, then bought in the next order.
      const buyer = (await identifyCustomer(c, merchant.merchantId, { phone: "081355500002" }, at(30)))!.customerId;
      const shown = await getRecommendations(c, { merchantId: merchant.merchantId, storeId: merchant.storeIds[0], source: "qr_table", placement: "cart", catalog, cart, customerId: buyer, now: at(31) });
      const croissant = shown.find((r) => r.dishId === d.Croissant.id)!;
      expect(await recordOfferOutcome(c, merchant.merchantId, croissant.impressionId, "accepted", at(31))).toBe(true);
      expect(await recordOfferOutcome(c, merchant.merchantId, croissant.impressionId, "dismissed", at(31))).toBe(false);
      await applyOrderSnapshot(c, orderSnapshot(merchant, { phone: "081355500002", lines: [{ dish: "Kopi Susu" }, { dish: "Croissant", qty: 2 }], at: new Date(at(31).getTime() + 10 * 60_000) }), at(31), { rewardOnSale: ALWAYS_ON_SALE });
      const impression = await c.selectFrom("crm_offer_impressions").select(["outcome", "added_revenue"]).where("id", "=", croissant.impressionId).executeTakeFirstOrThrow();
      expect(impression).toEqual({ outcome: "purchased", added_revenue: "54000" });
    });

    it("ranks the best sellers of the last days by quantity, by store, without orders that never happened (ORD2-18a)", async () => {
      const merchant = await seedMerchant(db, "terlaris");
      const c = crmDb(db);
      const d = merchant.dishes;
      const now = at(60);
      const day = (n: number) => new Date(now.getTime() - n * 86_400_000);
      const sell = async (i: number, dish: string, when: Date, extra: { qty?: number; status?: string; storeIndex?: number } = {}) =>
        applyOrderSnapshot(c, orderSnapshot(merchant, { phone: `0813666${String(i).padStart(4, "0")}`, lines: [{ dish, qty: extra.qty ?? 1 }], at: when, status: extra.status, storeIndex: extra.storeIndex }), when, { rewardOnSale: ALWAYS_ON_SALE });
      await sell(1, "Croissant", day(2), { qty: 3 });
      await sell(2, "Kopi Susu", day(3), { qty: 2 });
      await sell(3, "Es Teh Lemon", day(4), { qty: 2 });
      await sell(4, "Kentang Goreng", day(5), { qty: 9, status: "cancelled" });
      await sell(5, "Rice Bowl Beef Teriyaki", day(40), { qty: 9 });
      await sell(6, "Americano", day(6), { qty: 1, storeIndex: 1 });
      // Two dishes tied on quantity come out in dish-id order, every time.
      const tied = [d["Kopi Susu"].id, d["Es Teh Lemon"].id].sort();
      expect(await topSellingDishIds(c, merchant.merchantId, { limit: 4, now })).toEqual([d.Croissant.id, ...tied, d.Americano.id]);
      // A longer window brings the old sale in; a store keeps only its own.
      expect((await topSellingDishIds(c, merchant.merchantId, { days: 90, limit: 1, now }))[0]).toBe(d["Rice Bowl Beef Teriyaki"].id);
      expect(await topSellingDishIds(c, merchant.merchantId, { storeId: merchant.storeIds[1], limit: 4, now })).toEqual([d.Americano.id]);
      expect(await topSellingDishIds(c, merchant.merchantId, { limit: 0, now })).toEqual([]);
    });

    it("credits an accepted offer to the order it was sent with, for a guest with no number (ORD2-18b-2)", async () => {
      const merchant = await seedMerchant(db, "atribusi-tawaran");
      const c = crmDb(db);
      const d = merchant.dishes;
      const catalog = Object.entries(d).map(([name, dish]) => ({ id: dish.id, name, price: dish.price, categoryIds: [dish.categoryId], imageUrl: null, available: true }));
      const cart = [{ dishId: d["Kopi Susu"].id, qty: 1, lineTotal: 28000, optionIds: [] }];
      // The store's best seller is what is offered when nothing else applies.
      for (let k = 0; k < 3; k++) await applyOrderSnapshot(c, orderSnapshot(merchant, { phone: `08135559000${k}`, lines: [{ dish: "Croissant" }], at: at(35 + k) }), at(35 + k), { rewardOnSale: ALWAYS_ON_SALE });
      const [offer] = await getRecommendations(c, { merchantId: merchant.merchantId, storeId: merchant.storeIds[0], source: "web", placement: "cart", catalog, cart, limit: 1, now: at(40) });
      await recordOfferOutcome(c, merchant.merchantId, offer.impressionId, "accepted", at(40));
      const snapshot = orderSnapshot(merchant, { phone: null, lines: [{ dish: "Kopi Susu" }, { dish: Object.keys(d).find((name) => d[name].id === offer.dishId)! }], at: new Date(at(40).getTime() + 10 * 60_000) });
      // The link the order route writes when the order is placed with the offer's id.
      await c.updateTable("crm_offer_impressions").set({ source_order_id: snapshot.orderId }).where("id", "=", offer.impressionId).execute();
      await applyOrderSnapshot(c, snapshot, at(40), { rewardOnSale: ALWAYS_ON_SALE });
      const row = await c.selectFrom("crm_offer_impressions").select(["outcome", "added_revenue"]).where("id", "=", offer.impressionId).executeTakeFirstOrThrow();
      expect(row.outcome).toBe("purchased");
      expect(Number(row.added_revenue)).toBeGreaterThan(0);
    });

    it("credits one sale once when a numbered guest has a linked offer and another shown offer for the same dish", async () => {
      const merchant = await seedMerchant(db, "atribusi-ganda");
      const c = crmDb(db);
      const d = merchant.dishes;
      const catalog = Object.entries(d).map(([name, dish]) => ({ id: dish.id, name, price: dish.price, categoryIds: [dish.categoryId], imageUrl: null, available: true }));
      const cart = [{ dishId: d["Kopi Susu"].id, qty: 1, lineTotal: 28000, optionIds: [] }];
      for (let k = 0; k < 3; k++) await applyOrderSnapshot(c, orderSnapshot(merchant, { phone: `08135558000${k}`, lines: [{ dish: "Croissant" }], at: at(35 + k) }), at(35 + k), { rewardOnSale: ALWAYS_ON_SALE });
      const guest = (await identifyCustomer(c, merchant.merchantId, { phone: "081355580009" }, at(39)))!.customerId;
      const ask = (placement: "cart" | "dish") => getRecommendations(c, { merchantId: merchant.merchantId, storeId: merchant.storeIds[0], source: "web", placement, catalog, cart, customerId: guest, limit: 1, now: at(40) });
      const [first] = await ask("cart");
      const [second] = await ask("dish");
      expect(second.impressionId).not.toBe(first.impressionId);
      expect(second.dishId).toBe(first.dishId);
      await recordOfferOutcome(c, merchant.merchantId, first.impressionId, "accepted", at(40));
      const name = Object.keys(d).find((n) => d[n].id === first.dishId)!;
      const snapshot = orderSnapshot(merchant, { phone: "081355580009", lines: [{ dish: "Kopi Susu" }, { dish: name }], at: new Date(at(40).getTime() + 10 * 60_000) });
      await c.updateTable("crm_offer_impressions").set({ source_order_id: snapshot.orderId }).where("id", "=", first.impressionId).execute();
      await applyOrderSnapshot(c, snapshot, at(40), { rewardOnSale: ALWAYS_ON_SALE });
      const rows = await c.selectFrom("crm_offer_impressions").select(["outcome", "added_revenue"]).where("customer_id", "=", guest).execute();
      expect(rows.filter((r) => r.outcome === "purchased")).toHaveLength(1);
    });

    it("counts no new impression for a dish this visit already counted, and returns it without an id (#1050)", async () => {
      const merchant = await seedMerchant(db, "tayang-sekali");
      const c = crmDb(db);
      const d = merchant.dishes;
      const catalog = Object.entries(d).map(([name, dish]) => ({ id: dish.id, name, price: dish.price, categoryIds: [dish.categoryId], imageUrl: null, available: true }));
      const cart = [{ dishId: d["Kopi Susu"].id, qty: 1, lineTotal: 28000, optionIds: [] }];
      for (let k = 0; k < 2; k++) await applyOrderSnapshot(c, orderSnapshot(merchant, { phone: `08135559100${k}`, lines: [{ dish: "Croissant" }, { dish: "Banana Bread" }], at: at(30 + k) }), at(30 + k), { rewardOnSale: ALWAYS_ON_SALE });
      const ask = (countedDishIds: string[]) => getRecommendations(c, { merchantId: merchant.merchantId, storeId: merchant.storeIds[0], source: "web", placement: "dish", catalog, cart, limit: 6, countedDishIds, now: at(40) });
      const first = await ask([]);
      expect(first.length).toBeGreaterThan(1);
      expect(first.every((offer) => offer.impressionId)).toBe(true);
      const second = await ask([first[0].dishId]);
      expect(second.find((offer) => offer.dishId === first[0].dishId)?.impressionId).toBeNull();
      expect(second.filter((offer) => offer.dishId !== first[0].dishId).every((offer) => offer.impressionId)).toBe(true);
      const rows = await c.selectFrom("crm_offer_impressions").select("id").where("merchant_id", "=", merchant.merchantId).where("dish_id", "=", first[0].dishId).execute();
      expect(rows).toHaveLength(1);
    });

    it("rejects rules that point at dishes outside the merchant's menu", async () => {
      const known = { dishIds: new Set([menu.dishes.Croissant.id]), categoryIds: new Set<string>(), optionIds: new Set<string>() };
      await expect(
        saveOfferRule(
          crm,
          menu.merchantId,
          null,
          {
            name: "Salah",
            offerType: "cross_sell",
            triggerDishId: null,
            triggerCategoryId: null,
            minCartTotal: 0,
            offerDishId: other.dishes.Croissant.id,
            offerOptionId: null,
            headline: "Coba ini",
            specialPrice: null,
            placements: ["cart"],
            sources: null,
            priority: 0,
            isActive: true,
          },
          known,
        ),
      ).rejects.toThrow(/tidak ditemukan/);
    });

    it("records browsing, ties it to the customer at checkout, and keeps kiosks anonymous", async () => {
      const sessionId = crypto.randomUUID();
      const r = await recordBehavior(
        crm,
        { id: sessionId, merchantId: menu.merchantId, anonymousId: "anon-1", storeId: menu.storeIds[0], source: "qr_table", deviceId: null },
        [
          { type: "dish_view", dishId: menu.dishes["Matcha Latte"].id, occurredAt: at(0) },
          { type: "cart_add", dishId: menu.dishes["Matcha Latte"].id, occurredAt: at(0) },
          { type: "dish_view", occurredAt: at(0) },
          { type: "nonsense" as never, occurredAt: at(0) },
        ],
        at(0),
      );
      expect(r.accepted).toBe(2);
      const customerId = await customerOf("081234567890");
      await identifySession(crm, { merchantId: menu.merchantId, sessionId, customerId, identifiedBy: "phone_typed" });
      const linked = await crm.selectFrom("crm_behavior_events").select("customer_id").where("session_id", "=", sessionId).execute();
      expect(linked.every((e) => e.customer_id === customerId)).toBe(true);

      const kiosk = crypto.randomUUID();
      await recordBehavior(crm, { id: kiosk, merchantId: menu.merchantId, anonymousId: "should-drop", storeId: menu.storeIds[0], source: "kiosk", deviceId: null }, [], at(0));
      expect((await crm.selectFrom("crm_tracking_sessions").select("anonymous_id").where("id", "=", kiosk).executeTakeFirstOrThrow()).anonymous_id).toBeNull();
      // Another merchant cannot write into this session.
      await expect(recordBehavior(crm, { id: sessionId, merchantId: other.merchantId, anonymousId: null, storeId: null, source: "web", deviceId: null }, [], at(0))).rejects.toThrow();
    });
  });

  describe("member QR", () => {
    it("works once, only before it expires, only at its merchant", async () => {
      const customerId = await customerOf("081234567891");
      const { token } = await issueMemberToken(crm, menu.merchantId, customerId, at(0));
      expect(await redeemMemberToken(crm, other.merchantId, token, null, at(0))).toBeNull();
      expect(await redeemMemberToken(crm, menu.merchantId, token, null, at(0))).toBe(customerId);
      expect(await redeemMemberToken(crm, menu.merchantId, token, null, at(0))).toBeNull();
      const late = await issueMemberToken(crm, menu.merchantId, customerId, at(0));
      expect(await redeemMemberToken(crm, menu.merchantId, late.token, null, new Date(at(0).getTime() + 121_000))).toBeNull();
    });
  });

  describe("segments", () => {
    it("counts presets against hand-checked data", async () => {
      const merchant = await seedMerchant(db, "segmen");
      const c = crmDb(db);
      const now = at(100);
      const plan: { orders: number[]; source?: "kiosk" }[] = [
        { orders: [99] }, // new: joined recently, one order
        { orders: [60, 70, 80, 90, 95] }, // loyal: 5 orders, recent
        { orders: [40, 50] }, // at risk: 2 orders, last 50 days ago
        { orders: [1] }, // lost: last order 99 days ago
        { orders: [97], source: "kiosk" }, // new and kiosk
      ];
      for (const [i, p] of plan.entries()) {
        for (const d of p.orders) {
          await applyOrderSnapshot(c, orderSnapshot(merchant, { phone: `08136660${i}000`, lines: [{ dish: "Kopi Susu" }], source: p.source, at: at(d) }), at(d), { rewardOnSale: ALWAYS_ON_SALE });
        }
      }
      const counts = Object.fromEntries(await Promise.all(SEGMENT_PRESETS.map(async (p) => [p.key, await countSegment(c, merchant.merchantId, p.rules, now)])));
      // "New" is by join date and one order: the first and the last customer.
      expect(counts).toMatchObject({ new: 2, loyal: 1, at_risk: 1, lost: 1, kiosk: 1, big_spender: 0 });
    });
  });

  describe("privacy and reporting", () => {
    it("erases a customer's personal data but keeps the sales numbers", async () => {
      const phone = "081234567899";
      const r = await applyOrderSnapshot(crm, orderSnapshot(menu, { phone, email: "hapus@example.com", name: "Hapus Saya", lines: [{ dish: "Kopi Susu" }], at: at(0) }), at(0), { rewardOnSale: ALWAYS_ON_SALE });
      await eraseCustomer(crm, menu.merchantId, r.customerId!, crypto.randomUUID(), at(1));
      expect(await getCustomer(crm, menu.merchantId, r.customerId!)).toMatchObject({ name: null, identities: [], pointsBalance: 0 });
      expect(await crm.selectFrom("crm_orders").select("id").where("customer_id", "=", r.customerId!).execute()).toHaveLength(1);
      // The same number later becomes a new profile.
      const again = await identifyCustomer(crm, menu.merchantId, { phone }, at(2));
      expect(again?.customerId).not.toBe(r.customerId);
    });

    it("builds the overview from the same numbers as the profiles", async () => {
      const overview = await crmOverview(crm, menu.merchantId, at(-1), at(30));
      const all = await listCustomers(crm, menu.merchantId, { pageSize: 100 });
      expect(overview.members).toBe(all.total);
      expect(overview.tiers.reduce((s, t) => s + t.members, 0)).toBe(overview.members);
      // 1 March 11:00 WIB to 1 April 11:00 WIB touches 32 calendar days.
      expect(overview.daily).toHaveLength(32);
      expect(overview.daily[0].day).toBe("2026-03-01");
      expect(overview.daily.reduce((s, d) => s + d.memberRevenue, 0)).toBe(overview.memberRevenue);
      const outstanding = await crm.selectFrom("crm_customers").select((eb) => eb.fn.sum<string>("points_balance").as("s")).where("merchant_id", "=", menu.merchantId).where("status", "=", "active").executeTakeFirstOrThrow();
      expect(overview.points.outstanding).toBe(toInt(outstanding.s));
    });
  });

  describe("scheduler", () => {
    it("lets two overlapping ticks run without sending or expiring anything twice", async () => {
      const merchant = await seedMerchant(db, "jadwal");
      const c = crmDb(db);
      for (let i = 0; i < 40; i++) {
        const r = await applyOrderSnapshot(c, orderSnapshot(merchant, { phone: `08133400${String(i).padStart(4, "0")}`, name: `Tamu ${i}`, lines: [{ dish: "Kopi Susu" }], at: at(0) }), at(0), { rewardOnSale: ALWAYS_ON_SALE });
        await recordConsent(c, merchant.merchantId, r.customerId!, "whatsapp", true, "checkout", null, at(0));
      }
      const segmentId = await saveSegment(c, merchant.merchantId, null, { name: "Semua", description: null, rules: { minOrders: 1 } }, at(1));
      const templateId = await saveTemplate(c, merchant.merchantId, null, { name: "Halo", channel: "whatsapp", purpose: "marketing", subject: null, body: "Halo {{nama}}, poin kamu {{poin}}.", providerTemplateName: "halo_v1" });
      const campaignId = await saveCampaign(c, merchant.merchantId, null, { name: "Halo semua", segmentId, templateId, voucherProgramId: null, holdoutPercent: 0, attributionDays: 7 });
      await scheduleCampaign(c, merchant.merchantId, campaignId, at(2), at(1));

      // A year later the points expire in the same ticks.
      const now = at(400);
      const sender = new FakeMessageSender();
      const [a, b] = await Promise.all([runCrmMaintenance(c, sender, now), runCrmMaintenance(c, sender, now)]);
      expect(a.campaignsRun + b.campaignsRun).toBe(1);
      expect(a.nightlyMerchants + b.nightlyMerchants).toBeGreaterThanOrEqual(1);
      const messages = await c.selectFrom("crm_messages").select(["customer_id", "status", "to_address"]).where("campaign_id", "=", campaignId).execute();
      expect(messages).toHaveLength(40);
      expect(new Set(messages.map((m) => m.customer_id)).size).toBe(40);
      expect(messages.every((m) => m.status === "sent")).toBe(true);
      // The sender also delivers other merchants' queued messages; count only this campaign's.
      const addresses = new Set(messages.map((m) => m.to_address));
      const delivered = sender.sent.filter((m) => addresses.has(m.to));
      expect(delivered).toHaveLength(40);
      expect(new Set(delivered.map((m) => m.to)).size).toBe(40);
      expect(await ledgerViolations(c, merchant.merchantId)).toEqual([]);
      const balances = await c.selectFrom("crm_customers").select("points_balance").where("merchant_id", "=", merchant.merchantId).execute();
      expect(balances.every((row) => Number(row.points_balance) === 0)).toBe(true);
    });
  });

  describe("things that must not break the tick or bring back erased data", () => {
    const voucherInput = (name: string, endsAt: Date | null): VoucherProgramInput => ({
      name,
      discountType: "amount",
      value: 10000,
      maxDiscount: null,
      minSpend: 0,
      freeDishId: null,
      storeIds: null,
      channels: null,
      sharedCode: null,
      validDays: 7,
      startsAt: null,
      endsAt,
      usageLimit: null,
      perCustomerLimit: 1,
      pointsCost: null,
      minTierRank: 0,
      isActive: true,
    });

    it("suppresses messages whose voucher program has ended instead of failing the tick", async () => {
      const merchant = await seedMerchant(db, "voucher-habis");
      const c = crmDb(db);
      for (let i = 0; i < 3; i++) {
        const r = await applyOrderSnapshot(c, orderSnapshot(merchant, { phone: `08133500${String(i).padStart(4, "0")}`, name: `Tamu ${i}`, lines: [{ dish: "Kopi Susu" }], at: at(0) }), at(0), { rewardOnSale: ALWAYS_ON_SALE });
        await recordConsent(c, merchant.merchantId, r.customerId!, "whatsapp", true, "checkout", null, at(0));
      }
      const voucherProgramId = await saveVoucherProgram(c, merchant.merchantId, null, voucherInput("Promo kilat", at(1)));
      const segmentId = await saveSegment(c, merchant.merchantId, null, { name: "Semua", description: null, rules: { minOrders: 1 } }, at(0));
      const templateId = await saveTemplate(c, merchant.merchantId, null, { name: "Promo", channel: "whatsapp", purpose: "marketing", subject: null, body: "Pakai {{kode_voucher}}.", providerTemplateName: "promo_v1" });
      const campaignId = await saveCampaign(c, merchant.merchantId, null, { name: "Telat", segmentId, templateId, voucherProgramId, holdoutPercent: 0, attributionDays: 7 });
      await scheduleCampaign(c, merchant.merchantId, campaignId, at(0, 1), at(0));
      // A first-order automation tied to the ended program must not block new members' orders.
      await saveAutomation(c, merchant.merchantId, null, { name: "Selamat datang", trigger: "first_order", days: 0, templateId, voucherProgramId, cooldownDays: 0, isActive: true });

      const report = await runCrmMaintenance(c, null, at(3));
      expect(report.errors).toEqual([]);
      expect(report.campaignsRun).toBe(1);
      const messages = await c.selectFrom("crm_messages").select(["status", "suppressed_reason"]).where("campaign_id", "=", campaignId).execute();
      expect(messages).toHaveLength(3);
      expect(messages.every((m) => m.status === "suppressed" && m.suppressed_reason === "voucher_unavailable")).toBe(true);

      const late = await applyOrderSnapshot(c, orderSnapshot(merchant, { phone: "081335009999", lines: [{ dish: "Kopi Susu" }], at: at(3) }), at(3), { rewardOnSale: ALWAYS_ON_SALE });
      expect(late.firstOrder).toBe(true);
      expect(await ledgerViolations(c, merchant.merchantId)).toEqual([]);
    });

    it("withdraws the vouchers of a cancelled campaign's unsent messages", async () => {
      const merchant = await seedMerchant(db, "batal-kampanye");
      const c = crmDb(db);
      for (let i = 0; i < 4; i++) {
        const r = await applyOrderSnapshot(c, orderSnapshot(merchant, { phone: `08133600${String(i).padStart(4, "0")}`, lines: [{ dish: "Kopi Susu" }], at: at(0) }), at(0), { rewardOnSale: ALWAYS_ON_SALE });
        await recordConsent(c, merchant.merchantId, r.customerId!, "whatsapp", true, "checkout", null, at(0));
      }
      const voucherProgramId = await saveVoucherProgram(c, merchant.merchantId, null, voucherInput("Promo", null));
      const segmentId = await saveSegment(c, merchant.merchantId, null, { name: "Semua", description: null, rules: { minOrders: 1 } }, at(0));
      const templateId = await saveTemplate(c, merchant.merchantId, null, { name: "Promo", channel: "whatsapp", purpose: "marketing", subject: null, body: "Pakai {{kode_voucher}}.", providerTemplateName: "promo_v1" });
      const campaignId = await saveCampaign(c, merchant.merchantId, null, { name: "Batal", segmentId, templateId, voucherProgramId, holdoutPercent: 0, attributionDays: 7 });
      await scheduleCampaign(c, merchant.merchantId, campaignId, at(0, 1), at(0));
      await runDueCampaigns(c, at(0, 1));
      // Queued but not yet sent (no provider), then staff cancel it.
      await c.updateTable("crm_campaigns").set({ status: "sending" }).where("id", "=", campaignId).execute();
      await cancelCampaign(c, merchant.merchantId, campaignId);
      const vouchers = await c.selectFrom("crm_vouchers").select("status").where("program_id", "=", voucherProgramId).execute();
      expect(vouchers).toHaveLength(4);
      expect(vouchers.every((v) => v.status === "void")).toBe(true);
      expect((await runDueCampaigns(c, at(0, 2))).queued).toBe(0);
    });

    it("lets a platform admin erase, and a late refund on an old order never rebuilds the person", async () => {
      const merchant = await seedMerchant(db, "hapus-data");
      const c = crmDb(db);
      const phone = "081336000001";
      const orderId = crypto.randomUUID();
      const r = await applyOrderSnapshot(c, orderSnapshot(merchant, { orderId, phone, email: "hapus2@example.com", name: "Rahasia", lines: [{ dish: "Kopi Susu" }], at: at(0) }), at(0), { rewardOnSale: ALWAYS_ON_SALE });
      await eraseCustomer(c, merchant.merchantId, r.customerId!, null, at(1));

      const refund = await applyOrderSnapshot(
        c,
        orderSnapshot(merchant, { orderId, phone, email: "hapus2@example.com", name: "Rahasia", lines: [{ dish: "Kopi Susu" }], at: at(0), refunded: 5000 }),
        at(2), { rewardOnSale: ALWAYS_ON_SALE }
      );
      expect(refund.skipped).toBe("customer_erased");
      const people = await c.selectFrom("crm_customers").select(["id", "status", "full_name"]).where("merchant_id", "=", merchant.merchantId).execute();
      expect(people).toEqual([{ id: r.customerId, status: "erased", full_name: null }]);
      expect(await c.selectFrom("crm_identities").select("id").where("merchant_id", "=", merchant.merchantId).execute()).toEqual([]);
      const order = await c.selectFrom("crm_orders").select(["customer_id", "refunded_amount"]).where("source_order_id", "=", orderId).executeTakeFirstOrThrow();
      expect({ ...order, refunded_amount: Number(order.refunded_amount) }).toEqual({ customer_id: r.customerId, refunded_amount: 5000 });
    });

    it("refuses to record consent for another merchant's customer", async () => {
      const a = await seedMerchant(db, "izin-a");
      const b = await seedMerchant(db, "izin-b");
      const c = crmDb(db);
      const r = await applyOrderSnapshot(c, orderSnapshot(a, { phone: "081337000001", lines: [{ dish: "Kopi Susu" }], at: at(0) }), at(0), { rewardOnSale: ALWAYS_ON_SALE });
      await expect(recordConsent(c, b.merchantId, r.customerId!, "whatsapp", true, "studio", null, at(1))).rejects.toMatchObject({ code: "not_found" });
    });
  });
});
