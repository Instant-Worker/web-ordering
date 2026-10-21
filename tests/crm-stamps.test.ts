import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { crmDb, inTransaction, type CrmDb } from "@/server/crm/db";
import { identifyCustomer, markVerified } from "@/server/crm/customers";
import { applyOrderSnapshot } from "@/server/crm/orders";
import { creditPoints, debitPoints, holdPointsForOrder, listLedger } from "@/server/crm/points";
import { PROGRAM_DEFAULTS, PROGRAM_MODE_LOCKED, ensureProgram, modeLockedMessage, modeSwitchState, readProgram, saveProgram, saveTiers } from "@/server/crm/program";
import { ensureMerchantProgram, loadRewardBlocks, stampRewardOnSale } from "@/server/crm-bridge";
import { getVoucherProgram, listVoucherPrograms, redeemReward, saveVoucherProgram } from "@/server/crm/vouchers";
import { guestLoyalty, markPhoneVerified } from "@/server/crm/guest";
import { STAMP_CARD_FULL_NOTE } from "@/server/crm/stamps";
import { ALWAYS_ON_SALE, freshDatabase, ledgerViolations, orderSnapshot, seedMerchant, testDatabaseUrl, type Menu } from "./crm-fixtures";

vi.mock("server-only", () => ({}));

const day = 86_400_000;
const T0 = new Date("2026-10-05T04:00:00Z");
const at = (days: number) => new Date(T0.getTime() + days * day);

describe.skipIf(!testDatabaseUrl)("kartu stempel: programme mode and the switch lock (#405 unit 2)", () => {
  let db: Kysely<DB>;
  let crm: CrmDb;
  let phoneNo = 0;
  const nextPhone = () => `08129990${String(++phoneNo).padStart(4, "0")}`;

  beforeAll(async () => {
    db = await freshDatabase();
    crm = crmDb(db);
  });

  afterAll(async () => {
    await db?.destroy();
  });

  const merchant = (slug: string) => seedMerchant(db, slug);
  const dishes = (menu: Menu) => new Map(Object.entries(menu.dishes).map(([name, dish]) => [dish.id, name]));
  const stamps = (menu: Menu, dish = "Kopi Susu") => ({ ...PROGRAM_DEFAULTS, mode: "stamps" as const, stampRewardDishId: menu.dishes[dish].id });
  /** A member with a points balance from one completed order (Rp56.000 → 5 points). */
  async function memberWithPoints(menu: Menu, when = at(0)) {
    const phone = nextPhone();
    await applyOrderSnapshot(crm, orderSnapshot(menu, { phone, lines: [{ dish: "Kopi Susu", qty: 2 }], at: when }), when, { rewardOnSale: ALWAYS_ON_SALE });
    const customerId = (await identifyCustomer(crm, menu.merchantId, { phone }, when))!.customerId;
    return customerId;
  }
  const balance = async (customerId: string) =>
    Number((await crm.selectFrom("crm_customers").select("points_balance").where("id", "=", customerId).executeTakeFirstOrThrow()).points_balance);

  it("switches a merchant with no balances to stamps, with the reward item as a hidden free-item voucher", async () => {
    const menu = await merchant("stempel-baru");
    const saved = await saveProgram(crm, menu.merchantId, stamps(menu), { dishes: dishes(menu) });
    expect(saved).toMatchObject({ mode: "stamps", stampsPerCard: 9, stampMinSpend: 15_000 });
    const reward = await getVoucherProgram(crm, menu.merchantId, saved.stampRewardProgramId!);
    expect(reward).toMatchObject({ discountType: "free_dish", freeDishId: menu.dishes["Kopi Susu"].id, pointsCost: null, isActive: true });
    expect(reward!.name).toContain("Kopi Susu");
    // Hidden from the voucher list and from the points reward catalogue.
    expect((await listVoucherPrograms(crm, menu.merchantId)).map((p) => p.id)).not.toContain(saved.stampRewardProgramId);

    // Picking another item updates the same voucher programme instead of adding one.
    const again = await saveProgram(crm, menu.merchantId, stamps(menu, "Croissant"), { dishes: dishes(menu) });
    expect(again.stampRewardProgramId).toBe(saved.stampRewardProgramId);
    expect((await getVoucherProgram(crm, menu.merchantId, again.stampRewardProgramId!))!.freeDishId).toBe(menu.dishes.Croissant.id);
  });

  it("refuses stamp mode without a reward item, and an item that is not on this merchant's menu", async () => {
    const menu = await merchant("stempel-tanpa-hadiah");
    const other = await merchant("stempel-menu-lain");
    await expect(saveProgram(crm, menu.merchantId, { ...PROGRAM_DEFAULTS, mode: "stamps" }, { dishes: dishes(menu) })).rejects.toThrow(/Pilih menu hadiah/);
    await expect(saveProgram(crm, menu.merchantId, stamps(other), { dishes: dishes(menu) })).rejects.toThrow(/Menu hadiah tidak ditemukan/);
    expect((await readProgram(crm, menu.merchantId))?.mode ?? "points").toBe("points");
  });

  it("refuses the switch once the programme was saved and a customer holds points", async () => {
    const menu = await merchant("stempel-terkunci");
    await saveProgram(crm, menu.merchantId, PROGRAM_DEFAULTS);
    const customerId = await memberWithPoints(menu);
    expect(await balance(customerId)).toBeGreaterThan(0);
    await expect(saveProgram(crm, menu.merchantId, stamps(menu), { dishes: dishes(menu) })).rejects.toThrow(PROGRAM_MODE_LOCKED);
    expect((await readProgram(crm, menu.merchantId))!.mode).toBe("points");
    expect(await balance(customerId)).toBeGreaterThan(0);
  });

  it("refuses the switch while points are held for an unpaid order, even with every balance at 0", async () => {
    const menu = await merchant("stempel-ditahan");
    await saveProgram(crm, menu.merchantId, PROGRAM_DEFAULTS);
    const customerId = await memberWithPoints(menu);
    const points = await balance(customerId);
    await inTransaction(crm, (trx) =>
      debitPoints(trx, { merchantId: menu.merchantId, customerId, kind: "redeem", points, idempotencyKey: `hold:${customerId}`, holdUntil: at(1), now: at(0) }),
    );
    expect(await balance(customerId)).toBe(0);
    await expect(saveProgram(crm, menu.merchantId, stamps(menu), { dishes: dishes(menu) })).rejects.toThrow(PROGRAM_MODE_LOCKED);
  });

  it("still saves the other rules while balances exist, as long as the mode stays (reverse case)", async () => {
    const menu = await merchant("stempel-aturan-lain");
    await saveProgram(crm, menu.merchantId, PROGRAM_DEFAULTS);
    await memberWithPoints(menu);
    const saved = await saveProgram(crm, menu.merchantId, { ...PROGRAM_DEFAULTS, spendPerPoint: 20_000 });
    expect(saved).toMatchObject({ mode: "points", spendPerPoint: 20_000 });
  });

  it("is not locked by another merchant's balances", async () => {
    const menu = await merchant("stempel-bebas");
    const other = await merchant("stempel-tetangga");
    await saveProgram(crm, menu.merchantId, PROGRAM_DEFAULTS);
    await saveProgram(crm, other.merchantId, PROGRAM_DEFAULTS);
    await memberWithPoints(other);
    expect((await saveProgram(crm, menu.merchantId, stamps(menu), { dishes: dishes(menu) })).mode).toBe("stamps");
  });

  it("refuses the switch for a never-saved programme once any customer holds points (PM CRM, 2026-10-20 22:49)", async () => {
    const menu = await merchant("stempel-belum-disimpan");
    const customerId = await memberWithPoints(menu);
    expect(await balance(customerId)).toBeGreaterThan(0);
    await expect(saveProgram(crm, menu.merchantId, stamps(menu), { dishes: dishes(menu), now: at(1) })).rejects.toThrow(
      "Mode tidak bisa diganti karena 1 pelanggan sudah memegang poin.",
    );
    const row = await crm.selectFrom("crm_programs").select(["mode", "saved_at"]).where("merchant_id", "=", menu.merchantId).executeTakeFirstOrThrow();
    expect(row).toEqual({ mode: "points", saved_at: null });
    expect(await balance(customerId)).toBe(5);
    expect((await listLedger(crm, menu.merchantId, customerId)).map((entry) => entry.kind)).toEqual(["earn"]);
  });

  it("refuses the switch for the Nostro seed shape: 279 customers holding 12.635 points, never saved, nothing redeemed (guard)", async () => {
    const menu = await merchant("stempel-seed-nostro");
    const rows = await crm
      .insertInto("crm_customers")
      .values(Array.from({ length: 279 }, () => ({ merchant_id: menu.merchantId })))
      .returning("id")
      .execute();
    // 12.635 = 199 × 45 + 80 × 46.
    await inTransaction(crm, async (trx) => {
      for (const [index, { id }] of rows.entries()) {
        const points = index < 80 ? 46 : 45;
        await creditPoints(trx, { merchantId: menu.merchantId, customerId: id, kind: "earn", points, idempotencyKey: `seed:${id}`, now: at(0), expiresAt: at(365) });
      }
    });
    const total = async () =>
      Number(
        (await crm.selectFrom("crm_customers").select((eb) => eb.fn.sum<string>("points_balance").as("sum")).where("merchant_id", "=", menu.merchantId).executeTakeFirstOrThrow()).sum,
      );
    expect(await total()).toBe(12_635);
    expect(await modeSwitchState(crm, menu.merchantId)).toEqual({ state: "locked", holders: 279 });

    await expect(saveProgram(crm, menu.merchantId, stamps(menu), { dishes: dishes(menu), now: at(1) })).rejects.toThrow(PROGRAM_MODE_LOCKED);
    await expect(saveProgram(crm, menu.merchantId, stamps(menu), { dishes: dishes(menu), now: at(1) })).rejects.toThrow(
      "Mode tidak bisa diganti karena 279 pelanggan sudah memegang poin.",
    );
    expect(await total()).toBe(12_635);
    expect((await readProgram(crm, menu.merchantId))?.mode ?? "points").toBe("points");
    const adjusts = await crm.selectFrom("crm_point_transactions").select("id").where("merchant_id", "=", menu.merchantId).where("kind", "<>", "earn").execute();
    expect(adjusts).toEqual([]);
  });

  it("refuses the switch while only points past their date are left unswept: they still count as held until the nightly job", async () => {
    const menu = await merchant("stempel-poin-lewat");
    const customerId = await memberWithPoints(menu, at(0));
    await expect(saveProgram(crm, menu.merchantId, stamps(menu), { dishes: dishes(menu), now: at(400) })).rejects.toThrow(PROGRAM_MODE_LOCKED);
    expect(await balance(customerId)).toBe(5);
  });

  it("keeps the strict lock for a never-saved programme once any customer redeemed (PM condition on decision 2)", async () => {
    const menu = await merchant("stempel-pernah-tukar");
    const customerId = await memberWithPoints(menu);
    const redeemer = await memberWithPoints(menu);
    await inTransaction(crm, (trx) =>
      debitPoints(trx, { merchantId: menu.merchantId, customerId: redeemer, kind: "redeem", points: 1, idempotencyKey: `redeem:${redeemer}`, now: at(0) }),
    );
    await expect(saveProgram(crm, menu.merchantId, stamps(menu), { dishes: dishes(menu) })).rejects.toThrow(PROGRAM_MODE_LOCKED);
    expect(await balance(customerId)).toBeGreaterThan(0);
  });

  describe("earning in stamp mode (#405 unit 3)", () => {
    async function stampMerchant(slug: string) {
      const menu = await merchant(slug);
      await saveProgram(crm, menu.merchantId, stamps(menu), { dishes: dishes(menu) });
      return menu;
    }
    /** Applies one order (or a later version of it) and returns the customer. */
    async function order(menu: Menu, phone: string, input: { orderId?: string; dish?: string; qty?: number; refunded?: number; status?: string; when?: Date }) {
      const when = input.when ?? at(0);
      const snapshot = orderSnapshot(menu, {
        orderId: input.orderId,
        phone,
        lines: [{ dish: input.dish ?? "Kopi Susu", qty: input.qty ?? 1 }],
        refunded: input.refunded,
        status: input.status,
        at: when,
      });
      const result = await applyOrderSnapshot(crm, snapshot, when, { rewardOnSale: ALWAYS_ON_SALE });
      return { customerId: result.customerId!, orderId: snapshot.orderId };
    }

    it("gives one stamp per completed order at or above the minimum, however large the order", async () => {
      const menu = await stampMerchant("stempel-dapat");
      const phone = nextPhone();
      const { customerId } = await order(menu, phone, { qty: 6 }); // Rp168.000: still 1 stamp
      expect(await balance(customerId)).toBe(1);
      await order(menu, phone, { dish: "Es Teh Lemon" }); // Rp20.000 ≥ Rp15.000
      expect(await balance(customerId)).toBe(2);
      expect(await ledgerViolations(crm, menu.merchantId)).toEqual([]);
    });

    it("gives no stamp below the minimum spend", async () => {
      const menu = await stampMerchant("stempel-kurang");
      await saveProgram(crm, menu.merchantId, { ...stamps(menu), stampMinSpend: 30_000 }, { dishes: dishes(menu) });
      const { customerId } = await order(menu, nextPhone(), {}); // Rp28.000 < Rp30.000
      expect(await balance(customerId)).toBe(0);
    });

    it("ignores the tier multiplier: a ×2 level still gets one stamp", async () => {
      const menu = await stampMerchant("stempel-level");
      await saveTiers(crm, menu.merchantId, [{ id: null, name: "Semua", minSpend: 0, earnMultiplier: 2, benefits: null, color: "#8a8f98" }]);
      const { customerId } = await order(menu, nextPhone(), {});
      expect(await balance(customerId)).toBe(1);
    });

    it("keeps the stamp after a partial refund that leaves the minimum, and takes it back below it or on a full refund", async () => {
      const menu = await stampMerchant("stempel-refund");
      const phone = nextPhone();
      const first = await order(menu, phone, {}); // Rp28.000
      await order(menu, phone, { orderId: first.orderId, refunded: 10_000, when: at(1) }); // Rp18.000 left
      expect(await balance(first.customerId)).toBe(1);
      await order(menu, phone, { orderId: first.orderId, refunded: 20_000, when: at(2) }); // Rp8.000 left
      expect(await balance(first.customerId)).toBe(0);

      const second = await order(menu, phone, { when: at(3) });
      expect(await balance(second.customerId)).toBe(1);
      await order(menu, phone, { orderId: second.orderId, refunded: 28_000, when: at(4) });
      expect(await balance(second.customerId)).toBe(0);
      expect(await ledgerViolations(crm, menu.merchantId)).toEqual([]);
    });

    it("never goes below 0 when the refunded order's stamp was already spent", async () => {
      const menu = await stampMerchant("stempel-sudah-dipakai");
      const phone = nextPhone();
      const { customerId, orderId } = await order(menu, phone, {});
      await inTransaction(crm, (trx) =>
        debitPoints(trx, { merchantId: menu.merchantId, customerId, kind: "redeem", points: 1, idempotencyKey: `spent:${customerId}`, now: at(0) }),
      );
      await order(menu, phone, { orderId, refunded: 28_000, when: at(1) });
      expect(await balance(customerId)).toBe(0);
      expect(await ledgerViolations(crm, menu.merchantId)).toEqual([]);
    });

    it("gives no stamp while the programme is paused, but still takes one back on a refund", async () => {
      const menu = await stampMerchant("stempel-jeda");
      const phone = nextPhone();
      const earned = await order(menu, phone, {});
      await saveProgram(crm, menu.merchantId, { ...stamps(menu), isActive: false }, { dishes: dishes(menu) });
      await order(menu, phone, { when: at(1) });
      expect(await balance(earned.customerId)).toBe(1);
      await order(menu, phone, { orderId: earned.orderId, refunded: 28_000, when: at(2) });
      expect(await balance(earned.customerId)).toBe(0);
    });

    it("leaves another merchant's ledger alone", async () => {
      const menu = await stampMerchant("stempel-sini");
      const other = await merchant("poin-sana");
      const phone = nextPhone();
      const here = await order(menu, phone, {});
      const there = await order(other, phone, {});
      expect(await balance(here.customerId)).toBe(1);
      expect(await balance(there.customerId)).toBe(2); // points mode: Rp28.000 / Rp10.000
    });

    it("never turns a refund of an order earned in points mode into a lost stamp (orders keep the mode they earned in)", async () => {
      const menu = await merchant("stempel-pesanan-lama");
      const phone = nextPhone();
      const old = await order(menu, phone, { qty: 2 }); // points mode: 5 points
      expect(await balance(old.customerId)).toBe(5);
      // The switch is free only with every balance at 0, so the customer spends the 5 first.
      await inTransaction(crm, (trx) =>
        debitPoints(trx, { merchantId: menu.merchantId, customerId: old.customerId, kind: "redeem", points: 5, idempotencyKey: `spend:${old.customerId}`, now: at(0) }),
      );
      await saveProgram(crm, menu.merchantId, stamps(menu), { dishes: dishes(menu), now: at(1) });
      await order(menu, phone, { when: at(2) });
      expect(await balance(old.customerId)).toBe(1);
      await order(menu, phone, { orderId: old.orderId, qty: 2, refunded: 56_000, when: at(3) });
      expect(await balance(old.customerId)).toBe(1);
      // And a partial refund of the old order earns no stamp either.
      await order(menu, phone, { orderId: old.orderId, qty: 2, refunded: 10_000, when: at(4) });
      expect(await balance(old.customerId)).toBe(1);
      expect(await ledgerViolations(crm, menu.merchantId)).toEqual([]);
    });
  });

  describe("a full card issues the free item (#405 unit 4)", () => {
    const card = (menu: Menu, extra: Partial<Parameters<typeof saveProgram>[2]> = {}) => ({ ...stamps(menu), stampsPerCard: 3, redeemRequiresVerified: false, ...extra });
    async function fullCardMerchant(slug: string, extra: Partial<Parameters<typeof saveProgram>[2]> = {}) {
      const menu = await merchant(slug);
      const program = await saveProgram(crm, menu.merchantId, card(menu, extra), { dishes: dishes(menu) });
      return { menu, rewardProgramId: program.stampRewardProgramId! };
    }
    async function visit(menu: Menu, phone: string, when: Date, orderId?: string, refunded?: number) {
      const snapshot = orderSnapshot(menu, { orderId, phone, lines: [{ dish: "Kopi Susu" }], refunded, at: when });
      const result = await applyOrderSnapshot(crm, snapshot, when, { rewardOnSale: ALWAYS_ON_SALE });
      return { customerId: result.customerId!, orderId: snapshot.orderId };
    }
    const rewards = (menu: Menu, customerId: string) =>
      crm.selectFrom("crm_vouchers").select(["program_id", "reason"]).where("merchant_id", "=", menu.merchantId).where("customer_id", "=", customerId).execute();

    it("issues one free-item voucher on the last stamp of the card and starts a new card", async () => {
      const { menu, rewardProgramId } = await fullCardMerchant("kartu-penuh");
      const phone = nextPhone();
      await visit(menu, phone, at(0));
      await visit(menu, phone, at(1));
      const { customerId } = await visit(menu, phone, at(2));
      expect(await rewards(menu, customerId)).toEqual([{ program_id: rewardProgramId, reason: "reward" }]);
      expect(await balance(customerId)).toBe(0);
      // The last stamp and the card's debit share a timestamp, so the history's order between them is not fixed.
      expect((await listLedger(crm, menu.merchantId, customerId)).find((entry) => entry.kind === "redeem")).toMatchObject({ points: -3, note: STAMP_CARD_FULL_NOTE });
      expect(await ledgerViolations(crm, menu.merchantId)).toEqual([]);
    });

    it("does not issue twice when the same order snapshot arrives again", async () => {
      const { menu } = await fullCardMerchant("kartu-ulang");
      const phone = nextPhone();
      await visit(menu, phone, at(0));
      await visit(menu, phone, at(1));
      const last = await visit(menu, phone, at(2));
      await visit(menu, phone, at(2), last.orderId);
      await visit(menu, phone, at(3), last.orderId);
      expect(await rewards(menu, last.customerId)).toHaveLength(1);
      expect(await balance(last.customerId)).toBe(0);
    });

    it("waits for a verified number when the programme asks for one, then issues every full card", async () => {
      const { menu } = await fullCardMerchant("kartu-tunggu", { redeemRequiresVerified: true });
      const phone = nextPhone();
      let customerId = "";
      for (let i = 0; i < 6; i++) customerId = (await visit(menu, phone, at(i))).customerId;
      expect(await rewards(menu, customerId)).toHaveLength(0);
      expect(await balance(customerId)).toBe(6); // two full cards, kept for the guest
      const identity = await crm.selectFrom("crm_identities").select("value").where("customer_id", "=", customerId).where("kind", "=", "phone").executeTakeFirstOrThrow();
      await markPhoneVerified(crm, menu.merchantId, identity.value, at(7), ALWAYS_ON_SALE);
      expect(await rewards(menu, customerId)).toHaveLength(2);
      expect(await balance(customerId)).toBe(0);
      expect(await ledgerViolations(crm, menu.merchantId)).toEqual([]);
    });

    it("keeps the voucher when a stamped order is refunded afterwards, and the balance never goes below 0", async () => {
      const { menu } = await fullCardMerchant("kartu-refund");
      const phone = nextPhone();
      await visit(menu, phone, at(0));
      await visit(menu, phone, at(1));
      const last = await visit(menu, phone, at(2));
      await visit(menu, phone, at(3), last.orderId, 28_000);
      expect(await rewards(menu, last.customerId)).toHaveLength(1);
      expect(await balance(last.customerId)).toBe(0);
      // The history says stempel, not poin (#557 QA S4).
      const reversal = (await listLedger(crm, menu.merchantId, last.customerId)).find((entry) => entry.kind === "reverse");
      expect(reversal?.note).toContain("Stempel kurang 1; sudah dipakai sebelumnya.");
      expect(await ledgerViolations(crm, menu.merchantId)).toEqual([]);
    });

    it("keeps the stamps and still syncs the order when the reward programme was switched off by hand", async () => {
      const { menu, rewardProgramId } = await fullCardMerchant("kartu-hadiah-mati");
      await crm.updateTable("crm_voucher_programs").set({ is_active: false }).where("id", "=", rewardProgramId).execute();
      const phone = nextPhone();
      let customerId = "";
      for (let i = 0; i < 3; i++) customerId = (await visit(menu, phone, at(i))).customerId;
      expect(await balance(customerId)).toBe(3);
      expect(await rewards(menu, customerId)).toHaveLength(0);
    });

    it("never issues a card voucher in points mode (reverse case)", async () => {
      const menu = await merchant("kartu-mode-poin");
      await saveProgram(crm, menu.merchantId, { ...PROGRAM_DEFAULTS, redeemRequiresVerified: false });
      const phone = nextPhone();
      let customerId = "";
      for (let i = 0; i < 4; i++) customerId = (await visit(menu, phone, at(i))).customerId;
      expect(await balance(customerId)).toBe(8); // Rp28.000 → 2 points, four times
      expect(await rewards(menu, customerId)).toHaveLength(0);
    });

    it("shows the guest a card of stamps and the card-full voucher, with no point rewards", async () => {
      const { menu } = await fullCardMerchant("kartu-tamu", { stampsPerCard: 4 });
      const phone = nextPhone();
      let customerId = "";
      for (let i = 0; i < 6; i++) customerId = (await visit(menu, phone, at(i))).customerId;
      const identity = await crm.selectFrom("crm_identities").select("value").where("customer_id", "=", customerId).where("kind", "=", "phone").executeTakeFirstOrThrow();
      const view = await guestLoyalty(crm, { merchantId: menu.merchantId, storeId: menu.storeIds[0], phone: identity.value, now: at(7), rewardOnSale: ALWAYS_ON_SALE });
      expect(view).toMatchObject({ mode: "stamps", stampsPerCard: 4 });
      expect(view.member?.stampCard).toEqual({ filled: 2, perCard: 4, waitingVerification: false, waitingReward: false });
      expect(view.member?.vouchers.map((v) => v.discountType)).toEqual(["free_dish"]);
      expect(view.member?.rewards).toEqual([]);
    });

    it("tells the guest a full card waits for a verified number", async () => {
      const { menu } = await fullCardMerchant("kartu-tamu-tunggu", { redeemRequiresVerified: true });
      const phone = nextPhone();
      let customerId = "";
      for (let i = 0; i < 3; i++) customerId = (await visit(menu, phone, at(i))).customerId;
      const identity = await crm.selectFrom("crm_identities").select("value").where("customer_id", "=", customerId).where("kind", "=", "phone").executeTakeFirstOrThrow();
      const view = await guestLoyalty(crm, { merchantId: menu.merchantId, storeId: menu.storeIds[0], phone: identity.value, now: at(4), rewardOnSale: ALWAYS_ON_SALE });
      expect(view.member?.stampCard).toEqual({ filled: 3, perCard: 3, waitingVerification: true, waitingReward: false });
    });

    it("refuses paying for an order with stamps", async () => {
      const { menu } = await fullCardMerchant("kartu-tanpa-bayar");
      const { customerId } = await visit(menu, nextPhone(), at(0));
      await expect(
        holdPointsForOrder(crm, { merchantId: menu.merchantId, customerId, orderId: crypto.randomUUID(), points: 1, orderSubtotal: 50_000, now: at(1) }),
      ).rejects.toThrow("Program ini memakai kartu stempel.");
    });

    it("refuses point rewards in stamp mode", async () => {
      const { menu } = await fullCardMerchant("kartu-tanpa-tukar");
      const { customerId } = await visit(menu, nextPhone(), at(0));
      const programId = await saveVoucherProgram(crm, menu.merchantId, null, {
        name: "Diskon 10rb",
        discountType: "amount",
        value: 10_000,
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
        pointsCost: 1,
        minTierRank: 0,
        isActive: true,
      });
      await expect(redeemReward(crm, { merchantId: menu.merchantId, customerId, programId, now: at(1) })).rejects.toThrow("Program ini memakai kartu stempel.");
      expect(await balance(customerId)).toBe(1);
    });
  });

  describe("the default mode of a new programme (#405 unit 5)", () => {
    const answer = (merchantId: string, businessType: string) =>
      db
        .insertInto("merchant_settings")
        .values({ merchant_id: merchantId, extra: JSON.stringify({ onboarding: { businessType, storeBand: "1", guestChannels: ["table_qr"], answeredAt: T0.toISOString() } }) })
        .onConflict((oc) => oc.column("merchant_id").doUpdateSet({ extra: (eb) => eb.ref("excluded.extra") }))
        .execute();

    it("starts a new cafe in stamp mode and a new restaurant in points mode", async () => {
      const cafe = await merchant("default-kafe");
      const resto = await merchant("default-resto");
      await answer(cafe.merchantId, "cafe");
      await answer(resto.merchantId, "restaurant");
      expect((await ensureMerchantProgram(db, cafe.merchantId)).mode).toBe("stamps");
      expect((await ensureMerchantProgram(db, resto.merchantId)).mode).toBe("points");
    });

    it("starts a merchant that never answered the business question in points mode", async () => {
      const unknown = await merchant("default-tanpa-jawaban");
      expect((await ensureMerchantProgram(db, unknown.merchantId)).mode).toBe("points");
    });

    it("never changes the mode of a cafe whose programme already exists (reverse case, DEFAULTS RULE)", async () => {
      const cafe = await merchant("default-kafe-lama");
      await ensureProgram(crm, cafe.merchantId);
      await answer(cafe.merchantId, "cafe");
      expect((await ensureMerchantProgram(db, cafe.merchantId)).mode).toBe("points");
      expect((await ensureProgram(crm, cafe.merchantId, { mode: "stamps" })).mode).toBe("points");
    });

    it("creates one stamp programme when the CRM layout and a page ask at the same time (#575)", async () => {
      const cafe = await merchant("default-kafe-bersamaan");
      await answer(cafe.merchantId, "cafe");
      // Next.js renders a layout and its page in parallel: both reach a merchant with no row.
      const [fromLayout, fromPage] = await Promise.all([ensureMerchantProgram(db, cafe.merchantId), ensureMerchantProgram(db, cafe.merchantId)]);
      expect([fromLayout.mode, fromPage.mode]).toEqual(["stamps", "stamps"]);
      const rows = await crm.selectFrom("crm_programs").select("mode").where("merchant_id", "=", cafe.merchantId).execute();
      expect(rows).toEqual([{ mode: "stamps" }]);
      const tiers = await crm.selectFrom("crm_tiers").select("rank").where("merchant_id", "=", cafe.merchantId).execute();
      expect(new Set(tiers.map((t) => t.rank)).size).toBe(tiers.length);
    });

    it("gives a new cafe's first member order a stamp", async () => {
      const cafe = await merchant("default-kafe-pesanan");
      await answer(cafe.merchantId, "cafe");
      await ensureMerchantProgram(db, cafe.merchantId);
      const result = await applyOrderSnapshot(crm, orderSnapshot(cafe, { phone: nextPhone(), lines: [{ dish: "Kopi Susu", qty: 3 }], at: at(0) }), at(0), { rewardOnSale: ALWAYS_ON_SALE });
      expect(await balance(result.customerId!)).toBe(1);
    });
  });

  describe("what Poin & hadiah says about switching (#405 unit 6)", () => {
    it("is free with no balances and locked with the holder count from the first balance, saved or not", async () => {
      const menu = await merchant("status-ganti-mode");
      expect(await modeSwitchState(crm, menu.merchantId)).toEqual({ state: "free", holders: 0 });
      await memberWithPoints(menu);
      await memberWithPoints(menu);
      expect(await modeSwitchState(crm, menu.merchantId)).toEqual({ state: "locked", holders: 2 });
      await saveProgram(crm, menu.merchantId, PROGRAM_DEFAULTS);
      expect(await modeSwitchState(crm, menu.merchantId)).toEqual({ state: "locked", holders: 2 });
    });

    it("is locked before the first save once anyone redeemed (PM condition)", async () => {
      const menu = await merchant("status-pernah-tukar");
      const customerId = await memberWithPoints(menu);
      await inTransaction(crm, (trx) =>
        debitPoints(trx, { merchantId: menu.merchantId, customerId, kind: "redeem", points: 1, idempotencyKey: `redeem-state:${customerId}`, now: at(0) }),
      );
      expect((await modeSwitchState(crm, menu.merchantId)).state).toBe("locked");
    });

    it("words the reason in the current unit, with the count", () => {
      expect(modeLockedMessage({ state: "locked", holders: 279 }, "points")).toBe(
        "Mode tidak bisa diganti karena 279 pelanggan sudah memegang poin. Hubungi dukungan Servana.",
      );
      expect(modeLockedMessage({ state: "locked", holders: 1_204 }, "stamps")).toBe(
        "Mode tidak bisa diganti karena 1.204 pelanggan sudah memegang stempel. Hubungi dukungan Servana.",
      );
      expect(modeLockedMessage({ state: "locked", holders: 0 }, "points")).toContain(PROGRAM_MODE_LOCKED);
      expect(modeLockedMessage({ state: "free", holders: 0 }, "points")).toBeNull();
    });
  });

  it("draws the guest card from live stamps only, as the full-card check counts them (review 5593213509, minor 3)", async () => {
    const menu = await merchant("stempel-kartu-hidup");
    await saveProgram(crm, menu.merchantId, { ...stamps(menu), stampsPerCard: 3 }, { dishes: dishes(menu) });
    const phone = nextPhone();
    // Two stamps that pass their date after 12 months and are not swept yet, then one live stamp.
    for (const when of [at(0), at(1), at(380)]) {
      await applyOrderSnapshot(crm, orderSnapshot(menu, { phone, lines: [{ dish: "Kopi Susu" }], at: when }), when, { rewardOnSale: ALWAYS_ON_SALE });
    }
    const customerId = (await identifyCustomer(crm, menu.merchantId, { phone }, at(380)))!.customerId;
    expect(await balance(customerId)).toBe(3);
    const identity = await crm.selectFrom("crm_identities").select("value").where("customer_id", "=", customerId).where("kind", "=", "phone").executeTakeFirstOrThrow();
    const view = await guestLoyalty(crm, { merchantId: menu.merchantId, storeId: menu.storeIds[0], phone: identity.value, now: at(381), rewardOnSale: ALWAYS_ON_SALE });
    expect(view.member?.stampCard).toEqual({ filled: 1, perCard: 3, waitingVerification: false, waitingReward: false });
    // The chip above the card reads the same live count (review 5594572092, minor 2).
    expect(view.member?.points).toBe(1);
  });

  it("gives the guest no tier and no level-up line in stamp mode (#557 QA S4)", async () => {
    const menu = await merchant("stempel-tanpa-level");
    await saveProgram(crm, menu.merchantId, stamps(menu), { dishes: dishes(menu) });
    const phone = nextPhone();
    await applyOrderSnapshot(crm, orderSnapshot(menu, { phone, lines: [{ dish: "Kopi Susu" }], at: at(0) }), at(0), { rewardOnSale: ALWAYS_ON_SALE });
    const customerId = (await identifyCustomer(crm, menu.merchantId, { phone }, at(0)))!.customerId;
    const identity = await crm.selectFrom("crm_identities").select("value").where("customer_id", "=", customerId).where("kind", "=", "phone").executeTakeFirstOrThrow();
    const view = await guestLoyalty(crm, { merchantId: menu.merchantId, storeId: menu.storeIds[0], phone: identity.value, now: at(1), rewardOnSale: ALWAYS_ON_SALE });
    expect(view.member).toMatchObject({ tier: null, nextTier: null });
  });

  it("tells the guest how many stamps expire on the earliest day, and only within 30 days (PM CRM on QA S4 item 5)", async () => {
    const menu = await merchant("stempel-hangus");
    await saveProgram(crm, menu.merchantId, stamps(menu), { dishes: dishes(menu) });
    const phone = nextPhone();
    // Two stamps on one day (11.00 and 14.00 WIB), one the next day: 12 months each.
    for (const when of [at(0), new Date(at(0).getTime() + 3 * 3_600_000), at(1)]) {
      await applyOrderSnapshot(crm, orderSnapshot(menu, { phone, lines: [{ dish: "Kopi Susu" }], at: when }), when, { rewardOnSale: ALWAYS_ON_SALE });
    }
    const customerId = (await identifyCustomer(crm, menu.merchantId, { phone }, at(1)))!.customerId;
    const identity = await crm.selectFrom("crm_identities").select("value").where("customer_id", "=", customerId).where("kind", "=", "phone").executeTakeFirstOrThrow();
    const view = (now: Date) => guestLoyalty(crm, { merchantId: menu.merchantId, storeId: menu.storeIds[0], phone: identity.value, now, rewardOnSale: ALWAYS_ON_SALE });
    // 2027-09-30, five days before the first two expire on 5 Oct 2027.
    const soon = (await view(at(360))).member?.nextExpiry;
    expect(soon?.points).toBe(2);
    expect(soon?.expiresAt.toISOString().slice(0, 10)).toBe("2027-10-05");
    // More than 30 days away: no line.
    expect((await view(at(300))).member?.nextExpiry).toBeNull();
  });

  describe("the reward item must be on sale (T-31, PM CRM 2026-10-20 22:49)", () => {
    /** Tebet and Blok M sell dine-in and takeaway. */
    async function shop(slug: string) {
      const menu = await merchant(slug);
      await db
        .insertInto("store_channels")
        .values(menu.storeIds.flatMap((store_id) => [{ store_id, channel: "dine_in" }, { store_id, channel: "takeaway" }]))
        .execute();
      return menu;
    }
    const soldOut = (menu: Menu, dish: string, storeIndex: number, channels: string[], isAvailable = false) =>
      db
        .insertInto("store_dish_prices")
        .values(channels.map((channel) => ({ store_id: menu.storeIds[storeIndex], dish_id: menu.dishes[dish].id, channel, is_available: isAvailable })))
        .onConflict((oc) => oc.columns(["store_id", "dish_id", "channel"]).doUpdateSet({ is_available: isAvailable }))
        .execute();
    const notSold = (menu: Menu, dish: string, storeIndex: number) =>
      db.insertInto("store_dish_not_sold").values({ store_id: menu.storeIds[storeIndex], dish_id: menu.dishes[dish].id }).execute();
    const context = async (menu: Menu) => ({ dishes: dishes(menu), unavailableDishes: await loadRewardBlocks(db, menu.merchantId) });

    it("names each item that is Habis or not sold at a branch, and only those", async () => {
      const menu = await shop("hadiah-alasan");
      await notSold(menu, "Croissant", 0);
      await soldOut(menu, "Kopi Susu", 1, ["dine_in", "takeaway"]);
      // Sold out on one channel only: still sold there (the Stok screen calls it mixed).
      await soldOut(menu, "Americano", 0, ["dine_in"]);
      const blocks = await loadRewardBlocks(db, menu.merchantId);
      expect(blocks.get(menu.dishes.Croissant.id)).toBe("Tidak dijual di Tebet");
      expect(blocks.get(menu.dishes["Kopi Susu"].id)).toBe("Habis di Blok M");
      expect(blocks.has(menu.dishes.Americano.id)).toBe(false);
      expect(blocks.size).toBe(2);
      // Another merchant's menu is not read.
      const other = await shop("hadiah-alasan-lain");
      expect((await loadRewardBlocks(db, other.merchantId)).size).toBe(0);
    });

    it("refuses to pick an item that is Habis or not sold at a branch, with the reason, on the server", async () => {
      const menu = await shop("hadiah-tolak");
      await notSold(menu, "Croissant", 1);
      await soldOut(menu, "Kopi Susu", 0, ["dine_in", "takeaway"]);
      await expect(saveProgram(crm, menu.merchantId, stamps(menu, "Croissant"), await context(menu))).rejects.toThrow(
        "Croissant tidak bisa jadi hadiah: Tidak dijual di Blok M.",
      );
      await expect(saveProgram(crm, menu.merchantId, stamps(menu, "Kopi Susu"), await context(menu))).rejects.toThrow(
        "Kopi Susu tidak bisa jadi hadiah: Habis di Tebet.",
      );
      expect((await readProgram(crm, menu.merchantId))?.mode ?? "points").toBe("points");
      // Reverse case: an item on sale everywhere is accepted.
      expect((await saveProgram(crm, menu.merchantId, stamps(menu, "Americano"), await context(menu))).mode).toBe("stamps");
    });

    it("keeps the saved reward when it runs out later, so the other rules still save", async () => {
      const menu = await shop("hadiah-habis-nanti");
      await saveProgram(crm, menu.merchantId, stamps(menu, "Kopi Susu"), await context(menu));
      await soldOut(menu, "Kopi Susu", 0, ["dine_in", "takeaway"]);
      const saved = await saveProgram(crm, menu.merchantId, { ...stamps(menu, "Kopi Susu"), stampsPerCard: 10 }, await context(menu));
      expect(saved.stampsPerCard).toBe(10);
    });

    it("keeps the stamps of a full card while the reward is Habis at the branch, and issues it once it is back", async () => {
      const menu = await shop("hadiah-kartu-penuh-habis");
      const program = await saveProgram(crm, menu.merchantId, { ...stamps(menu, "Croissant"), stampsPerCard: 3, redeemRequiresVerified: false }, await context(menu));
      const phone = nextPhone();
      const visit = (when: Date) =>
        applyOrderSnapshot(crm, orderSnapshot(menu, { phone, lines: [{ dish: "Kopi Susu" }], at: when }), when, {
          rewardOnSale: stampRewardOnSale(db, menu.merchantId, menu.storeIds[0]),
        });
      await visit(at(0));
      await visit(at(1));
      await soldOut(menu, "Croissant", 0, ["dine_in", "takeaway"]);
      const { customerId } = await visit(at(2));
      expect(await balance(customerId!)).toBe(3);
      const vouchers = () => crm.selectFrom("crm_vouchers").select("program_id").where("customer_id", "=", customerId!).execute();
      expect(await vouchers()).toEqual([]);

      await soldOut(menu, "Croissant", 0, ["dine_in", "takeaway"], true);
      await visit(at(3));
      expect(await vouchers()).toEqual([{ program_id: program.stampRewardProgramId }]);
      expect(await balance(customerId!)).toBe(1);
      expect(await ledgerViolations(crm, menu.merchantId)).toEqual([]);
    });

    it("tells the guest a full card waits for the reward while it is Habis at the branch (review 5594572092, minor 1)", async () => {
      const menu = await shop("hadiah-kartu-tunggu-stok");
      await saveProgram(crm, menu.merchantId, { ...stamps(menu, "Croissant"), stampsPerCard: 3, redeemRequiresVerified: false }, await context(menu));
      const phone = nextPhone();
      await soldOut(menu, "Croissant", 0, ["dine_in", "takeaway"]);
      let customerId = "";
      for (const day of [0, 1, 2]) {
        const when = at(day);
        customerId = (await applyOrderSnapshot(crm, orderSnapshot(menu, { phone, lines: [{ dish: "Kopi Susu" }], at: when }), when, {
          rewardOnSale: stampRewardOnSale(db, menu.merchantId, menu.storeIds[0]),
        })).customerId!;
      }
      const identity = await crm.selectFrom("crm_identities").select("value").where("customer_id", "=", customerId).where("kind", "=", "phone").executeTakeFirstOrThrow();
      const view = (storeIndex: number) =>
        guestLoyalty(crm, {
          merchantId: menu.merchantId,
          storeId: menu.storeIds[storeIndex],
          phone: identity.value,
          now: at(3),
          rewardOnSale: stampRewardOnSale(db, menu.merchantId, menu.storeIds[storeIndex]),
        });
      expect((await view(0)).member?.stampCard).toEqual({ filled: 3, perCard: 3, waitingVerification: false, waitingReward: true });
      // At a branch that has it, the card does not say it waits (reverse case).
      expect((await view(1)).member?.stampCard?.waitingReward).toBe(false);
    });

    it("checks the reward is on sale when markVerified issues a waiting card (review 5594572092, minor 3)", async () => {
      const menu = await shop("hadiah-verifikasi-studio");
      await saveProgram(crm, menu.merchantId, { ...stamps(menu, "Croissant"), stampsPerCard: 3, redeemRequiresVerified: true }, await context(menu));
      const phone = nextPhone();
      let customerId = "";
      for (const day of [0, 1, 2]) customerId = (await applyOrderSnapshot(crm, orderSnapshot(menu, { phone, lines: [{ dish: "Kopi Susu" }], at: at(day) }), at(day), { rewardOnSale: ALWAYS_ON_SALE })).customerId!;
      const vouchers = () => crm.selectFrom("crm_vouchers").select("id").where("customer_id", "=", customerId).execute();
      await markVerified(crm, menu.merchantId, customerId, "phone", at(3), async () => false);
      expect(await vouchers()).toEqual([]);
      expect(await balance(customerId)).toBe(3);
      await markVerified(crm, menu.merchantId, customerId, "phone", at(4), ALWAYS_ON_SALE);
      expect(await vouchers()).toHaveLength(1);
      expect(await balance(customerId)).toBe(0);
    });

    it("tells a branch where the reward is on sale from one where it is not, and anywhere from nowhere", async () => {
      const menu = await shop("hadiah-di-cabang");
      const croissant = menu.dishes.Croissant.id;
      await notSold(menu, "Croissant", 0);
      expect(await stampRewardOnSale(db, menu.merchantId, menu.storeIds[0])(croissant)).toBe(false);
      expect(await stampRewardOnSale(db, menu.merchantId, menu.storeIds[1])(croissant)).toBe(true);
      // A sign-in has no branch: the card fills when the item is on sale at one branch at least.
      expect(await stampRewardOnSale(db, menu.merchantId, null)(croissant)).toBe(true);
      await soldOut(menu, "Croissant", 1, ["dine_in", "takeaway"]);
      expect(await stampRewardOnSale(db, menu.merchantId, null)(croissant)).toBe(false);
      // An item switched off in the menu is never on sale.
      await db.updateTable("dishes").set({ is_active: false }).where("id", "=", menu.dishes.Americano.id).execute();
      expect(await stampRewardOnSale(db, menu.merchantId, menu.storeIds[1])(menu.dishes.Americano.id)).toBe(false);
    });
  });
});
