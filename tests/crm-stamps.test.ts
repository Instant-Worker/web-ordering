import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { crmDb, inTransaction, type CrmDb } from "@/server/crm/db";
import { identifyCustomer } from "@/server/crm/customers";
import { applyOrderSnapshot } from "@/server/crm/orders";
import { debitPoints, listLedger } from "@/server/crm/points";
import { PROGRAM_DEFAULTS, PROGRAM_SWITCHED_NOTE, PROGRAM_MODE_LOCKED, readProgram, saveProgram } from "@/server/crm/program";
import { getVoucherProgram, listVoucherPrograms } from "@/server/crm/vouchers";
import { freshDatabase, ledgerViolations, orderSnapshot, seedMerchant, testDatabaseUrl, type Menu } from "./crm-fixtures";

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
    await applyOrderSnapshot(crm, orderSnapshot(menu, { phone, lines: [{ dish: "Kopi Susu", qty: 2 }], at: when }), when);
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

  it("zeroes hidden points with a ledger entry when the programme was never saved and nobody redeemed (decision 2)", async () => {
    const menu = await merchant("stempel-belum-disimpan");
    const customerId = await memberWithPoints(menu);
    expect(await balance(customerId)).toBeGreaterThan(0);
    const saved = await saveProgram(crm, menu.merchantId, stamps(menu), { dishes: dishes(menu), now: at(1) });
    expect(saved.mode).toBe("stamps");
    expect(await balance(customerId)).toBe(0);
    const ledger = await listLedger(crm, menu.merchantId, customerId);
    expect(ledger[0]).toMatchObject({ kind: "adjust", note: PROGRAM_SWITCHED_NOTE });
    expect(ledger[0].points).toBeLessThan(0);
    expect(PROGRAM_SWITCHED_NOTE).toBe("Program diganti sebelum dimulai");
    expect(await ledgerViolations(crm, menu.merchantId)).toEqual([]);

    // The first save closes the exception: switching back now meets the strict lock only if someone holds points.
    await memberWithPoints(menu, at(2));
    await expect(saveProgram(crm, menu.merchantId, PROGRAM_DEFAULTS)).rejects.toThrow(PROGRAM_MODE_LOCKED);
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
    expect((await listLedger(crm, menu.merchantId, customerId)).map((entry) => entry.note)).not.toContain(PROGRAM_SWITCHED_NOTE);
  });
});
