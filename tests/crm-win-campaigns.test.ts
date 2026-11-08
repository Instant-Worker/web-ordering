import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Kysely, PostgresDialect, sql } from "kysely";
import { Pool } from "pg";
import type { DB } from "@/server/db/types";
import { crmDb, toInt, type CrmDb } from "@/server/crm/db";
import { ERASED_NUMBER_MESSAGE, markPhonesErased } from "@/server/crm/erased-identities";
import { CrmError } from "@/server/crm/errors";
import { saveProgram, ensureProgram } from "@/server/crm/program";
import { saveVoucherProgram, type VoucherProgramInput } from "@/server/crm/vouchers";
import {
  bpToPercentText,
  chancePercentToBp,
  claimWinPrize,
  drawForOrder,
  findWinOffer,
  getWinDraw,
  listWinCampaigns,
  prizeBlocker,
  rollWins,
  saveWinCampaign,
  validateWinCampaign,
  winCampaignState,
  type KnownWinIds,
  type WinCampaignInput,
} from "@/server/crm/win-campaigns";
import { freshDatabase, ledgerViolations, orderSnapshot, seedMerchant, testDatabaseUrl, type LineSpec, type Menu } from "./crm-fixtures";

vi.mock("server-only", () => ({}));

const T0 = new Date("2026-10-06T04:00:00Z"); // 11:00 WIB
const win = () => 0; // a roll of 0 wins at any chance
const lose = () => 9_999; // loses below 100%

describe("chance and its input", () => {
  it("reads a percentage typed by staff as basis points, without floating point", () => {
    expect(chancePercentToBp("25")).toBe(2_500);
    expect(chancePercentToBp("12,5")).toBe(1_250);
    expect(chancePercentToBp("0.01")).toBe(1);
    expect(chancePercentToBp("100 %")).toBe(10_000);
    expect(chancePercentToBp("0")).toBeNull();
    expect(chancePercentToBp("100,01")).toBeNull();
    expect(chancePercentToBp("1,234")).toBeNull();
    expect(chancePercentToBp("lima")).toBeNull();
    expect(bpToPercentText(1_250)).toBe("12,5");
    expect(bpToPercentText(2_500)).toBe("25");
    expect(bpToPercentText(1)).toBe("0,01");
  });

  it("wins when the roll lands under the chance, and refuses a roll outside the range", () => {
    expect(rollWins(2_500, () => 2_499)).toBe(true);
    expect(rollWins(2_500, () => 2_500)).toBe(false);
    expect(rollWins(10_000, () => 9_999)).toBe(true);
    expect(rollWins(1, () => 0)).toBe(true);
    expect(() => rollWins(2_500, () => 10_000)).toThrow();
    expect(() => rollWins(2_500, () => 0.5)).toThrow();
  });

  it("uses crypto randomness by default: a 50% chance wins some and loses some", () => {
    const results = new Set(Array.from({ length: 200 }, () => rollWins(5_000)));
    expect(results).toEqual(new Set([true, false]));
  });
});

describe("campaign rules", () => {
  const base: WinCampaignInput = {
    name: "Gosok & Menang Oktober",
    kind: "scratch",
    startsAt: new Date("2026-10-01T00:00:00+07:00"),
    endsAt: new Date("2026-10-31T23:59:59+07:00"),
    storeIds: null,
    conditionType: "min_spend",
    minSpend: 75_000,
    conditionDishId: null,
    prizeType: "points",
    voucherProgramId: null,
    prizePoints: 50,
    quotaTotal: 100,
    winChanceBp: 2_500,
    isActive: true,
  };
  const refuse = (patch: Partial<WinCampaignInput>, message: RegExp) => expect(() => validateWinCampaign({ ...base, ...patch })).toThrow(message);

  it("accepts a complete campaign and refuses each missing or bad part", () => {
    expect(() => validateWinCampaign(base)).not.toThrow();
    refuse({ name: " " }, /Nama kartu gosok/);
    refuse({ kind: "spin" as never }, /jenis kartu gosok/);
    refuse({ endsAt: base.startsAt }, /setelah tanggal mulai/);
    refuse({ minSpend: 0 }, /lebih dari Rp0/);
    refuse({ conditionType: "dish", conditionDishId: null }, /menu yang harus dipesan/);
    refuse({ prizeType: "voucher", voucherProgramId: null }, /voucher hadiah/);
    refuse({ prizePoints: 0 }, /Poin hadiah/);
    refuse({ prizePoints: 2.5 }, /Poin hadiah/);
    refuse({ quotaTotal: 0 }, /Kuota hadiah/);
    refuse({ winChanceBp: 0 }, /Peluang menang/);
    refuse({ winChanceBp: 10_001 }, /Peluang menang/);
  });
});

describe("the Studio label follows the rule the guest side applies", () => {
  const live = { isActive: true, startsAt: new Date(T0.getTime() - 1), endsAt: new Date(T0.getTime() + 1), prizesWon: 0, quotaTotal: 5 };
  it("names why a campaign is not running", () => {
    expect(winCampaignState(live, null, T0)).toBe("live");
    expect(winCampaignState({ ...live, isActive: false }, null, T0)).toBe("inactive");
    expect(winCampaignState({ ...live, startsAt: new Date(T0.getTime() + 1) }, null, T0)).toBe("scheduled");
    expect(winCampaignState({ ...live, endsAt: T0 }, null, T0)).toBe("ended");
    expect(winCampaignState({ ...live, prizesWon: 5 }, null, T0)).toBe("quota_full");
    expect(winCampaignState(live, "Voucher hadiah sedang tidak aktif.", T0)).toBe("prize_blocked");
  });

  it("blocks a prize that cannot be paid out", () => {
    expect(prizeBlocker({ prizeType: "points" }, null, true, T0)).toBeNull();
    expect(prizeBlocker({ prizeType: "points" }, null, false, T0)).toMatch(/Program poin/);
    expect(prizeBlocker({ prizeType: "voucher" }, { isActive: true, endsAt: null }, false, T0)).toBeNull();
    expect(prizeBlocker({ prizeType: "voucher" }, { isActive: false, endsAt: null }, true, T0)).toMatch(/tidak aktif/);
    expect(prizeBlocker({ prizeType: "voucher" }, { isActive: true, endsAt: T0 }, true, T0)).toMatch(/berakhir/);
    expect(prizeBlocker({ prizeType: "voucher" }, null, true, T0)).toMatch(/tidak ditemukan/);
    // Stamp mode (#405): a points prize would land as stamps, so it is blocked; a voucher prize still works.
    expect(prizeBlocker({ prizeType: "points" }, null, { isActive: true, mode: "stamps" }, T0)).toMatch(/kartu stempel/);
    expect(prizeBlocker({ prizeType: "points" }, null, { isActive: true, mode: "points" }, T0)).toBeNull();
    expect(prizeBlocker({ prizeType: "voucher" }, { isActive: true, endsAt: null }, { isActive: true, mode: "stamps" }, T0)).toBeNull();
  });
});

describe.skipIf(!testDatabaseUrl)("self-order prize campaigns against PostgreSQL", () => {
  let db: Kysely<DB>;
  let wide: Kysely<DB>;
  let crm: CrmDb;
  let menu: Menu;
  let other: Menu;
  let voucherId: string;
  let otherVoucherId: string;

  const known = (m: Menu, voucherIds: string[]): KnownWinIds => ({
    storeIds: new Set(m.storeIds),
    dishIds: new Set(Object.values(m.dishes).map((d) => d.id)),
    voucherProgramIds: new Set(voucherIds),
  });
  const campaign = (_m: Menu, patch: Partial<WinCampaignInput> = {}): WinCampaignInput => ({
    name: "Langsung Menang",
    kind: "direct",
    startsAt: new Date(T0.getTime() - 86_400_000),
    endsAt: new Date(T0.getTime() + 7 * 86_400_000),
    storeIds: null,
    conditionType: "min_spend",
    minSpend: 50_000,
    conditionDishId: null,
    prizeType: "points",
    voucherProgramId: null,
    prizePoints: 40,
    quotaTotal: 10,
    winChanceBp: 10_000,
    isActive: true,
    ...patch,
  });
  const create = (patch: Partial<WinCampaignInput> = {}, m: Menu = menu) =>
    saveWinCampaign(crm, m.merchantId, null, campaign(m, patch), known(m, m === menu ? [voucherId] : [otherVoucherId]));
  // Kopi Susu 28.000 + Croissant 27.000 = 55.000, over the 50.000 minimum.
  const bigOrder: LineSpec[] = [{ dish: "Kopi Susu" }, { dish: "Croissant" }];
  const paid = (patch: Partial<Parameters<typeof orderSnapshot>[1]> = {}, m: Menu = menu) =>
    orderSnapshot(m, { lines: bigOrder, status: "placed", paymentStatus: "paid", source: "web", at: T0, ...patch });

  const voucherInput: VoucherProgramInput = {
    name: "Potongan Rp15.000",
    discountType: "amount",
    value: 15_000,
    maxDiscount: null,
    minSpend: 0,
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

  beforeAll(async () => {
    db = await freshDatabase();
    // A wider pool, so the concurrent draws below really run at the same time.
    wide = new Kysely<DB>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString: testDatabaseUrl, max: 14 }) }) });
    crm = crmDb(db);
    menu = await seedMerchant(db, "nostro");
    other = await seedMerchant(db, "kopi-lain");
    voucherId = await saveVoucherProgram(crm, menu.merchantId, null, voucherInput);
    otherVoucherId = await saveVoucherProgram(crm, other.merchantId, null, voucherInput);
    await ensureProgram(crm, menu.merchantId);
  });

  beforeEach(async () => {
    await db.deleteFrom("crm_win_draws").execute();
    await db.deleteFrom("crm_win_campaigns").execute();
  });

  afterAll(async () => {
    await wide?.destroy();
    await db?.destroy();
  });

  describe("Studio", () => {
    it("saves a campaign for the merchant and lists it with its numbers", async () => {
      const id = await create({ name: "Gosok Oktober", kind: "scratch", winChanceBp: 2_500, storeIds: [menu.storeIds[1]] });
      const [listed] = await listWinCampaigns(crm, menu.merchantId);
      expect(listed).toMatchObject({ id, name: "Gosok Oktober", kind: "scratch", winChanceBp: 2_500, storeIds: [menu.storeIds[1]], prizePoints: 40, quotaTotal: 10, prizesWon: 0, draws: 0, awarded: 0, unclaimed: 0 });
    });

    it("keeps merchants apart: another merchant's campaign is not listed, edited or allowed to name this merchant's ids", async () => {
      const mine = await create();
      const theirs = await create({ name: "Kampanye lain" }, other);
      expect((await listWinCampaigns(crm, menu.merchantId)).map((c) => c.id)).toEqual([mine]);
      expect((await listWinCampaigns(crm, other.merchantId)).map((c) => c.id)).toEqual([theirs]);
      await expect(saveWinCampaign(crm, menu.merchantId, theirs, campaign(menu), known(menu, [voucherId]))).rejects.toThrow(/tidak ditemukan/);
      await expect(saveWinCampaign(crm, menu.merchantId, null, campaign(menu, { storeIds: [other.storeIds[0]] }), known(menu, [voucherId]))).rejects.toThrow(/Cabang/);
      await expect(
        saveWinCampaign(crm, menu.merchantId, null, campaign(menu, { prizeType: "voucher", voucherProgramId: otherVoucherId }), known(menu, [voucherId])),
      ).rejects.toThrow(/Voucher hadiah/);
      await expect(
        saveWinCampaign(crm, menu.merchantId, null, campaign(menu, { conditionType: "dish", conditionDishId: other.dishes["Croissant"].id }), known(menu, [voucherId])),
      ).rejects.toThrow(/Menu syarat/);
    });

    it("hides a campaign for other stores from staff limited to some stores", async () => {
      await create({ name: "Hanya Blok M", storeIds: [menu.storeIds[1]] });
      await create({ name: "Semua toko" });
      expect((await listWinCampaigns(crm, menu.merchantId, [menu.storeIds[0]])).map((c) => c.name)).toEqual(["Semua toko"]);
    });

    it("refuses a quota smaller than the prizes already won", async () => {
      const id = await create({ quotaTotal: 5 });
      await drawForOrder(crm, paid(), { now: T0, roll: win });
      await drawForOrder(crm, paid(), { now: T0, roll: win });
      await expect(saveWinCampaign(crm, menu.merchantId, id, campaign(menu, { quotaTotal: 1 }), known(menu, [voucherId]))).rejects.toThrow(/Sudah 2 hadiah/);
      await expect(saveWinCampaign(crm, menu.merchantId, id, campaign(menu, { quotaTotal: 2 }), known(menu, [voucherId]))).resolves.toBe(id);
    });
  });

  describe("who may play", () => {
    it("offers the campaign only to a paid self order in the period, at its stores, that meets the condition", async () => {
      await create({ storeIds: [menu.storeIds[0]] });
      expect(await findWinOffer(crm, paid(), T0)).not.toBeNull();
      // Not paid: waiting for the gateway, pay at the cashier still open, or cancelled after paying.
      expect(await findWinOffer(crm, paid({ status: "pending_payment", paymentStatus: "pending" }), T0)).toBeNull();
      expect(await findWinOffer(crm, paid({ paymentStatus: "pay_at_counter" }), T0)).toBeNull();
      expect(await findWinOffer(crm, paid({ status: "cancelled" }), T0)).toBeNull();
      // Not a self order.
      expect(await findWinOffer(crm, paid({ source: "console" }), T0)).toBeNull();
      // Another store, under the minimum, outside the period, too long ago.
      expect(await findWinOffer(crm, paid({ storeIndex: 1 }), T0)).toBeNull();
      expect(await findWinOffer(crm, paid({ lines: [{ dish: "Kopi Susu" }] }), T0)).toBeNull();
      expect(await findWinOffer(crm, paid({ at: new Date(T0.getTime() - 2 * 86_400_000) }), T0)).toBeNull();
      expect(await findWinOffer(crm, paid(), new Date(T0.getTime() + 25 * 3_600_000))).toBeNull();
    });

    it("offers a merchant's order only that merchant's campaigns", async () => {
      // The other merchant runs a live campaign its own order qualifies for, so a missing merchant
      // filter would offer it to this merchant's order; the assertion is not vacuous.
      const theirs = await create({ name: "Kampanye lain" }, other);
      expect(await findWinOffer(crm, paid({}, other), T0)).toMatchObject({ id: theirs });
      expect(await findWinOffer(crm, paid(), T0)).toBeNull();
      const mine = await create();
      expect(await findWinOffer(crm, paid(), T0)).toMatchObject({ id: mine });
      expect(await findWinOffer(crm, paid({}, other), T0)).toMatchObject({ id: theirs });
    });

    it("lets a pay-at-counter order play once the cashier has taken its payment", async () => {
      await create();
      expect(await findWinOffer(crm, paid({ source: "qr_table", paymentStatus: "pay_at_counter" }), T0)).toBeNull();
      expect(await findWinOffer(crm, paid({ source: "qr_table", paymentStatus: "paid" }), T0)).not.toBeNull();
    });

    it("needs the dish itself, not the dish as a customization", async () => {
      await create({ conditionType: "dish", conditionDishId: menu.dishes["Croissant"].id });
      expect(await findWinOffer(crm, paid({ lines: [{ dish: "Croissant" }] }), T0)).not.toBeNull();
      expect(await findWinOffer(crm, paid({ lines: [{ dish: "Kopi Susu" }, { dish: "Americano" }] }), T0)).toBeNull();
    });

    it("does not offer a campaign whose prize cannot be paid out: voucher switched off, or loyalty programme off", async () => {
      await create({ prizeType: "voucher", voucherProgramId: voucherId });
      const program = (await crm.selectFrom("crm_voucher_programs").selectAll().where("id", "=", voucherId).executeTakeFirstOrThrow());
      await crm.updateTable("crm_voucher_programs").set({ is_active: false }).where("id", "=", voucherId).execute();
      expect(await findWinOffer(crm, paid(), T0)).toBeNull();
      await crm.updateTable("crm_voucher_programs").set({ is_active: program.is_active }).where("id", "=", voucherId).execute();
      expect(await findWinOffer(crm, paid(), T0)).not.toBeNull();

      await db.deleteFrom("crm_win_campaigns").execute();
      await create();
      const loyalty = await ensureProgram(crm, menu.merchantId);
      await saveProgram(crm, menu.merchantId, { ...loyalty, isActive: false });
      expect(await findWinOffer(crm, paid(), T0)).toBeNull();
      await saveProgram(crm, menu.merchantId, { ...loyalty, isActive: true });
    });
  });

  describe("the draw", () => {
    it("pays a member's win in bonus points through the points ledger", async () => {
      const id = await create({ prizePoints: 40 });
      const order = paid({ phone: "0812-7000-0001", name: "Sari" });
      const result = await drawForOrder(crm, order, { now: T0, roll: win });
      expect(result).toMatchObject({ outcome: "won", prizeStatus: "awarded", campaignName: "Langsung Menang", prize: { type: "points", points: 40 } });
      const draw = await crm.selectFrom("crm_win_draws").selectAll().where("source_order_id", "=", order.orderId).executeTakeFirstOrThrow();
      const tx = await crm.selectFrom("crm_point_transactions").selectAll().where("id", "=", draw.point_transaction_id!).executeTakeFirstOrThrow();
      expect(tx).toMatchObject({ kind: "bonus", points: 40, status: "posted", customer_id: draw.customer_id, idempotency_key: `win:${order.orderId}`, note: "Hadiah Langsung Menang" });
      const customer = await crm.selectFrom("crm_customers").select("points_balance").where("id", "=", draw.customer_id!).executeTakeFirstOrThrow();
      expect(toInt(customer.points_balance)).toBe(40);
      expect((await listWinCampaigns(crm, menu.merchantId)).find((c) => c.id === id)).toMatchObject({ prizesWon: 1, draws: 1, awarded: 1, unclaimed: 0 });
      expect(await ledgerViolations(crm, menu.merchantId)).toEqual([]);
    });

    it("pays a voucher win with a personal campaign voucher", async () => {
      await create({ prizeType: "voucher", voucherProgramId: voucherId });
      const order = paid({ phone: "0812-7000-0002" });
      const result = await drawForOrder(crm, order, { now: T0, roll: win });
      expect(result).toMatchObject({ outcome: "won", prizeStatus: "awarded", prize: { type: "voucher", name: "Potongan Rp15.000" } });
      expect(result!.voucherCode).toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
      const voucher = await crm.selectFrom("crm_vouchers").selectAll().where("code", "=", result!.voucherCode!).executeTakeFirstOrThrow();
      expect(voucher).toMatchObject({ merchant_id: menu.merchantId, program_id: voucherId, reason: "campaign", status: "active" });
      expect(voucher.expires_at).toEqual(new Date(T0.getTime() + 14 * 86_400_000));
    });

    it("records a loss without touching the quota or giving anything", async () => {
      const id = await create({ winChanceBp: 2_500 });
      const order = paid({ phone: "0812-7000-0003" });
      expect(await drawForOrder(crm, order, { now: T0, roll: () => 2_500 })).toMatchObject({ outcome: "lost", prizeStatus: null, voucherCode: null });
      expect((await listWinCampaigns(crm, menu.merchantId)).find((c) => c.id === id)).toMatchObject({ prizesWon: 0, draws: 1, awarded: 0 });
      expect(await crm.selectFrom("crm_point_transactions").select("id").where("idempotency_key", "=", `win:${order.orderId}`).executeTakeFirst()).toBeUndefined();
    });

    it("draws once per order: a second call gets the first result, even if the next roll would differ", async () => {
      await create({ winChanceBp: 5_000 });
      const order = paid({ phone: "0812-7000-0004" });
      const first = await drawForOrder(crm, order, { now: T0, roll: lose });
      const second = await drawForOrder(crm, order, { now: T0, roll: win });
      expect(first).toMatchObject({ outcome: "lost" });
      expect(second).toEqual(first);
      expect(await crm.selectFrom("crm_win_draws").select("id").where("source_order_id", "=", order.orderId).execute()).toHaveLength(1);
    });

    it("draws once per order under concurrent calls, and pays the prize once", async () => {
      const id = await create();
      const order = paid({ phone: "0812-7000-0005" });
      const results = await Promise.all(Array.from({ length: 8 }, () => drawForOrder(crmDb(wide), order, { now: T0, roll: win })));
      expect(new Set(results.map((r) => JSON.stringify(r))).size).toBe(1);
      expect(await crm.selectFrom("crm_win_draws").select("id").where("source_order_id", "=", order.orderId).execute()).toHaveLength(1);
      expect(await crm.selectFrom("crm_point_transactions").select("id").where("reference", "=", order.orderId).execute()).toHaveLength(1);
      expect((await listWinCampaigns(crm, menu.merchantId)).find((c) => c.id === id)!.prizesWon).toBe(1);
    });

    it("never gives more prizes than the quota when many orders draw at once", async () => {
      const id = await create({ quotaTotal: 3 });
      const orders = Array.from({ length: 12 }, (_, i) => paid({ phone: `0812-7100-00${String(i).padStart(2, "0")}` }));
      const results = await Promise.all(orders.map((order) => drawForOrder(crmDb(wide), order, { now: T0, roll: win })));
      const won = results.filter((r) => r?.outcome === "won");
      expect(won).toHaveLength(3);
      // Draws that came after the last prize either lost or found the campaign closed.
      expect(results.filter((r) => r === null || r.outcome === "lost")).toHaveLength(9);
      expect((await listWinCampaigns(crm, menu.merchantId)).find((c) => c.id === id)).toMatchObject({ prizesWon: 3, awarded: 3 });
      expect(await findWinOffer(crm, paid(), T0)).toBeNull();
    });

    it("refuses a claim from an erased number with the erased message, not 'invalid number' (#624)", async () => {
      await create({ prizeType: "voucher", voucherProgramId: voucherId });
      const order = paid({ phone: null });
      await drawForOrder(crm, order, { now: T0, roll: win });
      await markPhonesErased(crm, menu.merchantId, ["+6281270000555"], T0);
      await expect(claimWinPrize(crm, order, { phone: "0812-7000-0555" }, T0)).rejects.toThrow(ERASED_NUMBER_MESSAGE);
    });

    it("keeps a win for a guest without a phone as unclaimed, counted in the quota, and pays it when they give one", async () => {
      const id = await create({ prizeType: "voucher", voucherProgramId: voucherId });
      const order = paid({ phone: null });
      expect(await drawForOrder(crm, order, { now: T0, roll: win })).toMatchObject({ outcome: "won", prizeStatus: "unclaimed", voucherCode: null });
      expect((await listWinCampaigns(crm, menu.merchantId)).find((c) => c.id === id)).toMatchObject({ prizesWon: 1, unclaimed: 1, awarded: 0 });

      await expect(claimWinPrize(crm, order, { phone: "12" }, T0)).rejects.toThrow(/Nomor HP belum benar/);
      const claimed = await claimWinPrize(crm, order, { phone: "0812-7000-0006" }, T0);
      expect(claimed).toMatchObject({ outcome: "won", prizeStatus: "awarded" });
      expect(claimed.voucherCode).toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
      // A second claim, even with another number, changes nothing.
      expect(await claimWinPrize(crm, order, { phone: "0812-7000-0099" }, T0)).toEqual(claimed);
      const draw = await crm.selectFrom("crm_win_draws").selectAll().where("source_order_id", "=", order.orderId).executeTakeFirstOrThrow();
      expect(await crm.selectFrom("crm_vouchers").select("id").where("customer_id", "=", draw.customer_id!).execute()).toHaveLength(1);
      const owner = await crm.selectFrom("crm_identities").select("value").where("customer_id", "=", draw.customer_id!).execute();
      expect(owner.map((row) => row.value)).toEqual(["+6281270000006"]);
      expect((await listWinCampaigns(crm, menu.merchantId)).find((c) => c.id === id)).toMatchObject({ prizesWon: 1, unclaimed: 0, awarded: 1 });
    });

    it("refuses a claim for an order that lost, never played, or was cancelled after winning", async () => {
      await create({ winChanceBp: 5_000 });
      const lost = paid();
      await drawForOrder(crm, lost, { now: T0, roll: lose });
      await expect(claimWinPrize(crm, lost, { phone: "0812-7000-0007" }, T0)).rejects.toThrow(CrmError);
      await expect(claimWinPrize(crm, paid(), { phone: "0812-7000-0007" }, T0)).rejects.toThrow(/Tidak ada hadiah/);
      const cancelled = paid();
      await drawForOrder(crm, cancelled, { now: T0, roll: win });
      await expect(claimWinPrize(crm, { ...cancelled, status: "cancelled" }, { phone: "0812-7000-0007" }, T0)).rejects.toThrow(/dibatalkan/);
    });

    it("plays the campaign the guest was offered, not one that became eligible since, and refuses one that stopped", async () => {
      const offered = await create({ name: "Lama", prizePoints: 40, endsAt: new Date(T0.getTime() + 7 * 86_400_000) });
      const order = paid({ phone: "0812-7000-0010" });
      expect(await findWinOffer(crm, order, T0)).toMatchObject({ id: offered });
      // A campaign ending sooner now comes first for this order.
      const newer = await create({ name: "Baru", prizeType: "voucher", voucherProgramId: voucherId, endsAt: new Date(T0.getTime() + 86_400_000) });
      expect(await findWinOffer(crm, order, T0)).toMatchObject({ id: newer });
      const drawn = await drawForOrder(crm, order, { now: T0, roll: win, campaignId: offered });
      expect(drawn).toMatchObject({ campaignId: offered, campaignName: "Lama", prize: { type: "points", points: 40 } });
      expect(await crm.selectFrom("crm_win_draws").select("campaign_id").where("source_order_id", "=", order.orderId).executeTakeFirstOrThrow()).toEqual({ campaign_id: offered });

      // The offered campaign was switched off before the guest played: no draw, not another campaign's.
      const late = paid({ phone: "0812-7000-0011" });
      await crm.updateTable("crm_win_campaigns").set({ is_active: false }).where("id", "=", offered).execute();
      expect(await drawForOrder(crm, late, { now: T0, roll: win, campaignId: offered })).toBeNull();
      expect(await getWinDraw(crm, menu.merchantId, late.orderId)).toBeNull();
      // Another merchant's campaign id never plays for this order.
      const theirs = await create({ name: "Kampanye lain" }, other);
      expect(await drawForOrder(crm, late, { now: T0, roll: win, campaignId: theirs })).toBeNull();
      // Once drawn, the order keeps its draw whatever id a later call names.
      expect(await drawForOrder(crm, order, { now: T0, roll: lose, campaignId: newer })).toEqual(drawn);
    });

    it("records a win rolled after another order took the last prize as lost, without an error", async () => {
      const id = await create({ quotaTotal: 1 });
      const order = paid({ phone: "0812-7000-0012" });
      // Another draw holds the campaign row and is about to take the last prize.
      const holder = await wide.connection().execute(async (conn) => {
        await sql`BEGIN`.execute(conn);
        await sql`SELECT id FROM crm_win_campaigns WHERE id = ${id} FOR UPDATE`.execute(conn);
        // This draw has already found the campaign open and rolled a win; its quota update waits.
        const pending = drawForOrder(crm, order, { now: T0, roll: win });
        let waited = false;
        for (let i = 0; i < 250 && !waited; i++) {
          // Statistics are read once per transaction unless the snapshot is cleared.
          await sql`SELECT pg_stat_clear_snapshot()`.execute(conn);
          const waiting = await sql<{ n: string }>`
            SELECT count(*) AS n FROM pg_stat_activity
            WHERE datname = current_database() AND wait_event_type = 'Lock' AND query ILIKE '%update "crm_win_campaigns"%'`.execute(conn);
          waited = Number(waiting.rows[0].n) > 0;
          if (!waited) await new Promise((resolve) => setTimeout(resolve, 20));
        }
        expect(waited).toBe(true);
        await sql`UPDATE crm_win_campaigns SET prizes_won = quota_total WHERE id = ${id}`.execute(conn);
        await sql`COMMIT`.execute(conn);
        return pending;
      });
      expect(holder).toMatchObject({ outcome: "lost", prizeStatus: null });
      expect((await listWinCampaigns(crm, menu.merchantId)).find((c) => c.id === id)).toMatchObject({ prizesWon: 1, draws: 1, awarded: 0 });
      expect(await crm.selectFrom("crm_point_transactions").select("id").where("idempotency_key", "=", `win:${order.orderId}`).executeTakeFirst()).toBeUndefined();
    });

    it("keeps a voucher prize to one per order in the database, not only under the lock", async () => {
      await create({ prizeType: "voucher", voucherProgramId: voucherId });
      const order = paid({ phone: "0812-7000-0013" });
      const result = await drawForOrder(crm, order, { now: T0, roll: win });
      const voucher = await crm.selectFrom("crm_vouchers").selectAll().where("code", "=", result!.voucherCode!).executeTakeFirstOrThrow();
      expect(voucher.source_order_id).toBe(order.orderId);
      const second = {
        merchant_id: menu.merchantId,
        program_id: voucherId,
        customer_id: voucher.customer_id,
        reason: "campaign",
        expires_at: voucher.expires_at,
        source_order_id: order.orderId,
      };
      await expect(crm.insertInto("crm_vouchers").values({ ...second, code: "DUPE-0001" }).execute()).rejects.toThrow(/crm_vouchers_win_order_uq/);
      // Campaign vouchers sent by a message have no order and are not limited by it.
      await crm.insertInto("crm_vouchers").values({ ...second, code: "MSGA-0001", source_order_id: null }).execute();
      await crm.insertInto("crm_vouchers").values({ ...second, code: "MSGA-0002", source_order_id: null }).execute();
    });

    it("refuses bonus points above the cap in the database too", async () => {
      const id = await create();
      await expect(crm.updateTable("crm_win_campaigns").set({ prize_points: 1_000_001 }).where("id", "=", id).execute()).rejects.toThrow(/check constraint/);
      await crm.updateTable("crm_win_campaigns").set({ prize_points: 1_000_000 }).where("id", "=", id).execute();
    });

    it("answers a draw whose voucher programme has gone with a CRM error the route can show, not a crash", async () => {
      const lonely = await saveVoucherProgram(crm, menu.merchantId, null, { ...voucherInput, name: "Hilang" });
      await saveWinCampaign(crm, menu.merchantId, null, campaign(menu, { prizeType: "voucher", voucherProgramId: lonely }), known(menu, [lonely]));
      const order = paid({ phone: null });
      await drawForOrder(crm, order, { now: T0, roll: win });
      // The foreign key normally keeps the programme; drop it inside a rolled-back transaction to break the invariant.
      const rollback = new Error("rollback");
      await expect(
        db.transaction().execute(async (trx) => {
          await sql`ALTER TABLE crm_win_campaigns DROP CONSTRAINT crm_win_campaigns_merchant_id_voucher_program_id_fkey`.execute(trx);
          await trx.deleteFrom("crm_voucher_programs").where("id", "=", lonely).execute();
          await expect(getWinDraw(crmDb(trx), menu.merchantId, order.orderId)).rejects.toThrow(CrmError);
          throw rollback;
        }),
      ).rejects.toBe(rollback);
      expect(await getWinDraw(crm, menu.merchantId, order.orderId)).toMatchObject({ outcome: "won", prize: { type: "voucher", name: "Hilang" } });
    });

    it("does not draw for an order that may not play, and shows nothing for it", async () => {
      await create();
      const unpaid = paid({ status: "pending_payment", paymentStatus: "pending" });
      expect(await drawForOrder(crm, unpaid, { now: T0, roll: win })).toBeNull();
      expect(await getWinDraw(crm, menu.merchantId, unpaid.orderId)).toBeNull();
    });

    it("keeps draws per merchant: one merchant cannot read another's draw for the same order id", async () => {
      await create();
      const order = paid({ phone: "0812-7000-0008" });
      await drawForOrder(crm, order, { now: T0, roll: win });
      expect(await getWinDraw(crm, menu.merchantId, order.orderId)).not.toBeNull();
      expect(await getWinDraw(crm, other.merchantId, order.orderId)).toBeNull();
      expect(await getWinDraw(crm, menu.merchantId, randomUUID())).toBeNull();
    });
  });

  describe("the status page's bridge reads the order itself", () => {
    let seq = 0;
    // An order row as Servana Order saves it; "paid" here is what the payment code wrote, not a browser's word.
    const placeOrder = async (m: Menu, patch: { status?: string; payment_status?: string; customer_phone?: string | null } = {}) => {
      seq += 1;
      const dish = m.dishes["Rice Bowl Beef Teriyaki"];
      const order = await db
        .insertInto("orders")
        .values({
          merchant_id: m.merchantId,
          store_id: m.storeIds[0],
          source: "web",
          channel: "takeaway",
          business_date: "2026-10-06",
          order_no: `W-${String(seq).padStart(4, "0")}`,
          status: patch.status ?? "placed",
          payment_status: patch.payment_status ?? "paid",
          customer_phone: patch.customer_phone === undefined ? "+6281270009999" : patch.customer_phone,
          subtotal: dish.price,
          grand_total: dish.price,
          rounding_mode: "none",
          placed_at: new Date(),
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      await db
        .insertInto("order_items")
        .values({ order_id: order.id, dish_id: dish.id, name_snapshot: "Rice Bowl Beef Teriyaki", unit_price: dish.price, qty: 1, line_total: dish.price })
        .execute();
      return order.id;
    };

    it("offers, draws and then shows the draw for a paid order, and nothing for an unpaid one or another merchant", async () => {
      const { guestClaim, guestDraw, guestWinState } = await import("@/server/crm-bridge/win-campaign");
      const now = Date.now();
      const campaignId = await create({ name: "Gosok & Menang", kind: "scratch", startsAt: new Date(now - 3_600_000), endsAt: new Date(now + 86_400_000) });
      const id = await placeOrder(menu);
      const before = await guestWinState(db, menu.merchantId, id);
      // Before playing, the page gets the offer and no result.
      expect(before).toEqual({ offer: { campaignId, campaignName: "Gosok & Menang", kind: "scratch", prize: { type: "points", points: 40 } }, draw: null });
      expect(JSON.stringify(before)).not.toMatch(/outcome|won|lost/);
      const drawn = await guestDraw(db, menu.merchantId, id, campaignId);
      expect(drawn).toMatchObject({ outcome: "won", prizeStatus: "awarded" });
      expect(await guestWinState(db, menu.merchantId, id)).toEqual({ offer: null, draw: drawn });
      expect(await guestDraw(db, menu.merchantId, id, campaignId)).toEqual(drawn);

      expect(await guestWinState(db, other.merchantId, id)).toBeNull();
      expect(await guestDraw(db, other.merchantId, id, campaignId)).toBeUndefined();
      expect(await guestClaim(db, other.merchantId, id, "081270009998")).toBeUndefined();

      const unpaid = await placeOrder(menu, { status: "pending_payment", payment_status: "pending" });
      expect(await guestWinState(db, menu.merchantId, unpaid)).toEqual({ offer: null, draw: null });
      expect(await guestDraw(db, menu.merchantId, unpaid, campaignId)).toBeNull();
      const atCounter = await placeOrder(menu, { payment_status: "pay_at_counter" });
      expect(await guestDraw(db, menu.merchantId, atCounter, campaignId)).toBeNull();
      // The cashier takes the payment: the same order may now play.
      await db.updateTable("orders").set({ payment_status: "paid" }).where("id", "=", atCounter).execute();
      expect(await guestDraw(db, menu.merchantId, atCounter, campaignId)).toMatchObject({ outcome: "won" });
      // A draw naming a campaign the order was not offered plays nothing.
      const stranger = await placeOrder(menu);
      expect(await guestDraw(db, menu.merchantId, stranger, randomUUID())).toBeNull();
      expect(await guestWinState(db, menu.merchantId, stranger)).toMatchObject({ offer: { campaignId }, draw: null });
    });
  });
});
