import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { customerSummary, favouritesLine, skippedLine } from "@/app/admin/(app)/m/[merchant]/crm/_ui/format";
import { customerExportHref, type CustomerListState } from "@/app/admin/(app)/m/[merchant]/crm/_lib/customer-links";
import { CUSTOMER_FILTERS, listCustomers, updateProfile, type CustomerFilter, type CustomerListQuery } from "@/server/crm/customers";
import { crmDb, type CrmDb } from "@/server/crm/db";
import { GIVE_VOUCHER_DAYS, giveReward, giveVoucher } from "@/server/crm/give-voucher";
import { listCustomerMessages, saveTemplate } from "@/server/crm/messaging";
import { applyOrderSnapshot } from "@/server/crm/orders";
import { listMemberReport, memberReportCsv, parseMemberFilters } from "@/server/crm/member-report";
import { ensureProgram } from "@/server/crm/program";
import { monthStart } from "@/server/crm/time";
import { listCustomerVouchers, listVoucherPrograms, voidVoucher } from "@/server/crm/vouchers";
import { ALWAYS_ON_SALE, freshDatabase, orderSnapshot, seedMerchant, testDatabaseUrl, type Menu } from "./crm-fixtures";

vi.mock("server-only", () => ({}));

const day = 86_400_000;

describe("customer page sentences (#400 unit 9)", () => {
  const now = new Date("2026-10-19T05:00:00Z");

  it("says visits, last visit with its store, and spend in one sentence", () => {
    expect(customerSummary({ orderCount: 18, lastOrderAt: new Date(now.getTime() - 3 * day), lastStoreName: "Tebet", totalSpent: 1_240_000 }, now)).toBe(
      "Datang 18 kali, terakhir 3 hari lalu di Tebet. Total belanja Rp1.240.000.",
    );
    expect(customerSummary({ orderCount: 1, lastOrderAt: now, lastStoreName: null, totalSpent: 25_000 }, now)).toBe(
      "Datang 1 kali, terakhir hari ini. Total belanja Rp25.000.",
    );
    expect(customerSummary({ orderCount: 0, lastOrderAt: null, lastStoreName: null, totalSpent: 0 }, now)).toBe("Belum pernah memesan.");
  });

  it("lists at most three ordered dishes, most ordered first, and nothing for dishes only viewed", () => {
    expect(
      favouritesLine([
        { name: "Almond Croissant", orderCount: 5 },
        { name: "Kopi Susu Gula Aren", orderCount: 9 },
        { name: "Teh", orderCount: 0 },
        { name: "Nasi", orderCount: 2 },
        { name: "Roti", orderCount: 1 },
      ]),
    ).toBe("Yang disukai: Kopi Susu Gula Aren (9×), Almond Croissant (5×), Nasi (2×)");
    expect(favouritesLine([{ name: "Teh", orderCount: 0 }])).toBeNull();
  });

  it("starts a month at Jakarta midnight, also across a year", () => {
    expect(monthStart(new Date("2026-10-19T05:00:00Z")).toISOString()).toBe("2026-09-30T17:00:00.000Z");
    // 31 Oct 18:00 UTC is already 1 Nov in Jakarta.
    expect(monthStart(new Date("2026-10-31T18:00:00Z")).toISOString()).toBe("2026-10-31T17:00:00.000Z");
    expect(monthStart(new Date("2026-01-10T05:00:00Z"), 1).toISOString()).toBe("2025-11-30T17:00:00.000Z");
  });

  it("gives the three rewards of the design, and needs a dish for the free item", () => {
    expect(giveReward("amount", null)).toEqual({ kind: "amount", amount: 10_000, minSpend: 0 });
    expect(giveReward("percent", null)).toEqual({ kind: "percent", percent: 10, maxDiscount: null, minSpend: 0 });
    expect(() => giveReward("free_dish", null)).toThrow(/Pilih item/);
  });
});

describe("why a guest was skipped (PM CRM on #511)", () => {
  const oct12 = new Date("2026-10-12T05:00:00Z");
  it("names the promo cap and the day of the promo that counted", () => {
    expect(skippedLine({ suppressedReason: "promo_cap", capBy: oct12 }, 7)).toBe("Tidak dikirimi promo: sudah dapat promo minggu ini (12 Okt)");
    expect(skippedLine({ suppressedReason: "promo_cap", capBy: oct12 }, 14)).toBe("Tidak dikirimi promo: sudah dapat promo dalam 14 hari terakhir (12 Okt)");
    expect(skippedLine({ suppressedReason: "promo_cap", capBy: null }, 7)).toBe("Tidak dikirimi promo: sudah dapat promo minggu ini");
  });

  it("leaves other reasons and sent messages to the usual line", () => {
    expect(skippedLine({ suppressedReason: "no_consent", capBy: null }, 7)).toBeNull();
    expect(skippedLine({ suppressedReason: null, capBy: null }, 7)).toBeNull();
  });
});

describe("Beri voucher toast (PM CRM on #511)", () => {
  it("says where the voucher went and how the guest uses it, in PM CRM's words", () => {
    const source = readFileSync("src/app/admin/(app)/m/[merchant]/crm/_ui/GiveVoucher.tsx", "utf8");
    expect(source).toContain('"Voucher sudah masuk ke akun pelanggan ini. Mereka bisa memakainya saat pesan dengan no. HP yang sama."');
    expect(source).not.toMatch(/diberikan ke \$\{firstName\}/);
  });
});

describe.skipIf(!testDatabaseUrl)("customer list filters and Beri voucher against PostgreSQL (#400 unit 9)", () => {
  let db: Kysely<DB>;
  let c: CrmDb;
  const now = new Date("2026-10-19T05:00:00Z");

  beforeAll(async () => {
    db = await freshDatabase();
    c = crmDb(db);
  });

  afterAll(async () => {
    await db?.destroy();
  });

  const order = async (menu: Menu, phone: string, at: Date, storeIndex = 0) =>
    (await applyOrderSnapshot(c, orderSnapshot(menu, { phone, name: `Tamu ${phone.slice(-3)}`, lines: [{ dish: "Kopi Susu" }], at, storeIndex }), at, { rewardOnSale: ALWAYS_ON_SALE })).customerId!;

  const known = (menu: Menu) => ({
    dishIds: new Set(Object.values(menu.dishes).map((d) => d.id)),
    dishNames: new Map(Object.entries(menu.dishes).map(([name, d]) => [d.id, name])),
  });

  it("filters new this month, lapsed, highest level and birthday this month, per merchant", async () => {
    const menu = await seedMerchant(db, "filter-a");
    const other = await seedMerchant(db, "filter-b");
    await ensureProgram(c, menu.merchantId);
    const fresh = await order(menu, "081390000001", new Date(now.getTime() - 2 * day));
    const lapsed = await order(menu, "081390000002", new Date("2026-08-01T05:00:00Z"));
    const gold = await order(menu, "081390000003", new Date("2026-09-20T05:00:00Z"));
    await updateProfile(c, menu.merchantId, lapsed, { name: "Tamu lama", birthDate: "1990-10-02" });
    const goldTier = await c.selectFrom("crm_tiers").select("id").where("merchant_id", "=", menu.merchantId).orderBy("rank", "desc").executeTakeFirstOrThrow();
    await c.updateTable("crm_customers").set({ tier_id: goldTier.id }).where("id", "=", gold).execute();
    // Another merchant's customers match every filter but never show up.
    const elsewhere = await order(other, "081390000001", new Date(now.getTime() - 2 * day));
    await updateProfile(c, other.merchantId, elsewhere, { name: "Lain", birthDate: "1990-10-05" });

    // Last came seven months ago: past the lapsed rule's 180 days, so not "Lama tidak datang" (PM CRM on #511).
    const ancient = await order(menu, "081390000004", new Date("2026-03-10T05:00:00Z"));

    const ids = async (filter: CustomerFilter) =>
      (await listCustomers(c, menu.merchantId, { filter, now })).items.map((item) => item.id).sort();
    expect(await ids("all")).toEqual([fresh, lapsed, gold, ancient].sort());
    expect(await ids("new")).toEqual([fresh]);
    expect(await ids("lapsed")).toEqual([lapsed]);
    expect(await ids("top_level")).toEqual([gold]);
    expect(await ids("birthday")).toEqual([lapsed]);
  });

  it("downloads the rows the list shows, for every chip, a search and a sort (review of #511, major 2)", async () => {
    const menu = await seedMerchant(db, "unduh-a");
    const other = await seedMerchant(db, "unduh-b");
    await ensureProgram(c, menu.merchantId);
    const fresh = await order(menu, "081394000001", new Date(now.getTime() - 2 * day));
    const lapsed = await order(menu, "081394000002", new Date("2026-08-01T05:00:00Z"));
    await order(menu, "081394000002", new Date("2026-08-15T05:00:00Z"));
    const gold = await order(menu, "081394000003", new Date("2026-09-20T05:00:00Z"));
    await order(menu, "081394000004", new Date("2026-03-10T05:00:00Z"));
    // Two customers who last came at the same moment: the tie is broken the same way on screen and in the file.
    await order(menu, "081394000005", new Date("2026-10-10T05:00:00Z"));
    await order(menu, "081394000006", new Date("2026-10-10T05:00:00Z"));
    await updateProfile(c, menu.merchantId, lapsed, { name: "Tamu lama", birthDate: "1990-10-02" });
    const goldTier = await c.selectFrom("crm_tiers").select("id").where("merchant_id", "=", menu.merchantId).orderBy("rank", "desc").executeTakeFirstOrThrow();
    await c.updateTable("crm_customers").set({ tier_id: goldTier.id }).where("id", "=", gold).execute();
    await order(other, "081394000001", new Date(now.getTime() - 2 * day));

    const base = `/admin/m/unduh-a/crm/customers`;
    const states: CustomerListState[] = [
      ...CUSTOMER_FILTERS.map((f) => ({ filter: f.key })),
      { q: "Tamu lama" },
      { q: "Tamu lama", filter: "lapsed" },
      { q: "081394", sort: "spend" },
      { filter: "all", sort: "new" },
    ];
    for (const state of states) {
      const list = await listCustomers(c, menu.merchantId, {
        search: state.q,
        filter: state.filter as CustomerFilter | undefined,
        sort: state.sort as CustomerListQuery["sort"],
        pageSize: 100,
        now,
      });
      const href = customerExportHref(base, state);
      const filters = { ...parseMemberFilters(new URL(href, "https://studio.test").searchParams), now };
      const file = await listMemberReport(c, menu.merchantId, filters, { scope: null, pageSize: 100 });
      const label = JSON.stringify(state);
      expect(file.total, label).toBe(list.total);
      // In the same order too, ties included (review 5588323952): not sorted before comparing.
      expect(file.items.map((r) => r.id), label).toEqual(list.items.map((r) => r.id));
      const csv = await memberReportCsv(c, menu.merchantId, filters, { scope: null, fullContact: true, storeName: () => "" });
      expect(csv.rows, label).toBe(list.total);
    }
    // Sorted by spend, the file keeps the list's order.
    const bySpend = await listCustomers(c, menu.merchantId, { sort: "spend", pageSize: 100, now });
    const spendFile = await listMemberReport(
      c,
      menu.merchantId,
      { ...parseMemberFilters(new URL(customerExportHref(base, { sort: "spend" }), "https://studio.test").searchParams), now },
      { scope: null, pageSize: 100 },
    );
    expect(spendFile.items.map((r) => r.totalSpent)).toEqual(bySpend.items.map((r) => r.totalSpent));
    // The reverse case: the chips really narrow the file; "Semua" is everyone of this merchant only.
    const everyone = await listMemberReport(c, menu.merchantId, { ...parseMemberFilters(new URLSearchParams()), now }, { scope: null, pageSize: 100 });
    expect(everyone.total).toBe(6);
    const lapsedFile = await listMemberReport(c, menu.merchantId, { ...parseMemberFilters(new URLSearchParams("filter=lapsed")), now }, { scope: null, pageSize: 100 });
    expect(lapsedFile.items.map((r) => r.id)).toEqual([lapsed]);
    expect(fresh).not.toBe(lapsed);
  });

  it("gives one one-off voucher for a double tap, hidden from the voucher list, and Batalkan voids it", async () => {
    const menu = await seedMerchant(db, "give-a");
    const customer = await order(menu, "081391000001", new Date(now.getTime() - day));
    const input = { customerId: customer, choice: "free_dish" as const, dishId: menu.dishes["Kopi Susu"].id, issuedBy: null, scope: null };
    const [a, b] = await Promise.all([giveVoucher(c, menu.merchantId, input, known(menu), now), giveVoucher(c, menu.merchantId, input, known(menu), now)]);
    expect(a.voucherId).toBe(b.voucherId);
    expect([a.created, b.created].sort()).toEqual([false, true]);
    expect(a.expiresAt.getTime() - now.getTime()).toBeGreaterThanOrEqual((GIVE_VOUCHER_DAYS - 1) * day);
    const vouchers = await listCustomerVouchers(c, menu.merchantId, customer);
    expect(vouchers.map((v) => v.id)).toEqual([a.voucherId]);
    expect((await listVoucherPrograms(c, menu.merchantId, null)).some((p) => p.id === a.programId)).toBe(false);

    // A different reward right after is a second gift, not a repeat.
    const amount = await giveVoucher(c, menu.merchantId, { ...input, choice: "amount", dishId: null }, known(menu), now);
    expect(amount.voucherId).not.toBe(a.voucherId);

    await voidVoucher(c, menu.merchantId, a.voucherId, null);
    expect((await listCustomerVouchers(c, menu.merchantId, customer)).find((v) => v.id === a.voucherId)?.status).toBe("void");

    // Batalkan, then Beri voucher again with the same choice inside the repeat window: a new, usable
    // voucher, never the void one back (review of #511, major 1).
    await voidVoucher(c, menu.merchantId, amount.voucherId, null);
    const again = await giveVoucher(c, menu.merchantId, { ...input, choice: "amount", dishId: null }, known(menu), new Date(now.getTime() + 5_000));
    expect(again.created).toBe(true);
    expect(again.voucherId).not.toBe(amount.voucherId);
    const dishAgain = await giveVoucher(c, menu.merchantId, input, known(menu), new Date(now.getTime() + 6_000));
    expect(dishAgain.created).toBe(true);
    expect(dishAgain.voucherId).not.toBe(a.voucherId);
    const after = await listCustomerVouchers(c, menu.merchantId, customer);
    expect(after.find((v) => v.id === again.voucherId)?.status).toBe("active");
    expect(after.find((v) => v.id === dishAgain.voucherId)?.status).toBe("active");
    // The double-tap guard still holds for the new gift.
    expect((await giveVoucher(c, menu.merchantId, input, known(menu), new Date(now.getTime() + 7_000))).voucherId).toBe(dishAgain.voucherId);
  });

  it("finds the earlier promo a capped message gave way to, per merchant", async () => {
    const menu = await seedMerchant(db, "lewati-a");
    const other = await seedMerchant(db, "lewati-b");
    const customer = await order(menu, "081393000001", new Date("2026-10-01T05:00:00Z"));
    const theirs = await order(other, "081393000001", new Date("2026-10-01T05:00:00Z"));
    const promo = async (merchantId: string) =>
      saveTemplate(c, merchantId, null, { name: "Promo", channel: "whatsapp", purpose: "marketing", subject: null, body: "Halo {{nama}}", providerTemplateName: "promo_v1" });
    const [template, theirTemplate] = [await promo(menu.merchantId), await promo(other.merchantId)];
    const message = (merchantId: string, customerId: string, templateId: string, at: string, over: { status: string; suppressed_reason?: string }) =>
      c
        .insertInto("crm_messages")
        .values({ merchant_id: merchantId, customer_id: customerId, template_id: templateId, channel: "whatsapp", purpose: "marketing", dedupe_key: `t:${at}:${merchantId}`, created_at: new Date(at), ...over })
        .execute();
    await message(menu.merchantId, customer, template, "2026-10-12T05:00:00Z", { status: "sent" });
    // Another merchant's later promo to the same number never counts here.
    await message(other.merchantId, theirs, theirTemplate, "2026-10-14T05:00:00Z", { status: "sent" });
    await message(menu.merchantId, customer, template, "2026-10-15T05:00:00Z", { status: "suppressed", suppressed_reason: "promo_cap" });
    const rows = await listCustomerMessages(c, menu.merchantId, customer);
    expect(rows.map((r) => [r.suppressedReason, r.capBy?.toISOString() ?? null])).toEqual([
      ["promo_cap", "2026-10-12T05:00:00.000Z"],
      [null, null],
    ]);
  });

  it("refuses another merchant's customer or dish, and a customer outside the staff's stores", async () => {
    const menu = await seedMerchant(db, "give-b");
    const other = await seedMerchant(db, "give-c");
    const theirs = await order(other, "081392000001", now);
    const blokM = await order(menu, "081392000002", now, 1);
    const base = { choice: "amount" as const, dishId: null, issuedBy: null, scope: null };
    await expect(giveVoucher(c, menu.merchantId, { ...base, customerId: theirs }, known(menu), now)).rejects.toThrow();
    await expect(
      giveVoucher(c, menu.merchantId, { ...base, customerId: blokM, choice: "free_dish", dishId: other.dishes["Kopi Susu"].id }, known(menu), now),
    ).rejects.toThrow(/tidak ditemukan/);
    await expect(giveVoucher(c, menu.merchantId, { ...base, customerId: blokM, scope: [menu.storeIds[0]] }, known(menu), now)).rejects.toThrow();
    expect(await listCustomerVouchers(c, other.merchantId, theirs)).toEqual([]);
    expect(await listCustomerVouchers(c, menu.merchantId, blokM)).toEqual([]);
  });
});
