import { randomUUID } from "node:crypto";
import { sql, type Kysely } from "kysely";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  labelShift,
  listFlaggedShifts,
  refreshShiftAnomalies,
  scoreClosedShiftSafely,
  parseThreshold,
  scoreShifts,
  shiftForDoubleUse,
  cashierNumbers,
  setThresholds,
  shiftAnomalyDetail,
  thresholdPanel,
} from "@/server/anomaly/shifts";
import { RULES_VERSION } from "@/lib/anomaly/rules";
import type { CounterActor, CounterDevice } from "@/server/counter/auth";
import { runCommand } from "@/server/counter/commands";
import type { DB } from "@/server/db/types";
import { freshDatabase, testDatabaseUrl } from "./crm-fixtures";

vi.mock("server-only", () => ({}));

/** A small seeded generator, so six weeks of shifts are the same on every run. */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

const DISHES: [string, number][] = [
  ["Kopi Susu", 28000],
  ["Americano", 25000],
  ["Matcha Latte", 35000],
  ["Croissant", 27000],
  ["Nasi Ayam Sambal Matah", 48000],
];

/**
 * A Nostro-shaped merchant: Tebet with four cashiers on two shifts a day for six weeks, Blok M opened
 * last week with one cashier, a store manager limited to Blok M, the owner, and a second merchant.
 */
describe.skipIf(!testDatabaseUrl)("cashier shift anomalies against PostgreSQL", () => {
  let db: Kysely<DB>;
  const a = { merchant: "", tebet: "", blokm: "", owner: "", made: "", deviceTebet: "", deviceBlokm: "", printer: "", dishes: [] as { id: string; name: string; price: number }[] };
  const cashiers: Record<string, string> = {};
  const b = { merchant: "", store: "", cashier: "", device: "", dish: "" };
  let orderSeq = 0;

  async function member(merchantId: string, name: string, opts: { owner?: boolean } = {}) {
    const user = await db.insertInto("users").values({ email: `${name.toLowerCase()}-${merchantId.slice(0, 6)}@test.id`, full_name: name }).returning("id").executeTakeFirstOrThrow();
    // The owner has the system role "Owner", as sign-up creates it (src/server/onboarding/service.ts).
    const role = await db
      .insertInto("roles")
      .values(opts.owner ? { merchant_id: merchantId, name: "Owner", is_system: true } : { merchant_id: merchantId, name: `Peran ${name}` })
      .returning("id")
      .executeTakeFirstOrThrow();
    return (await db.insertInto("memberships").values({ user_id: user.id, merchant_id: merchantId, role_id: role.id, status: "active" }).returning("id").executeTakeFirstOrThrow()).id;
  }

  async function shift(store: string, device: string, cashier: string, date: string, hour: number, opts: { open?: boolean; opening?: number; diff?: number } = {}) {
    const openedAt = new Date(`${date}T${String(hour).padStart(2, "0")}:00:00+07:00`);
    const closedAt = new Date(openedAt.getTime() + 7 * 3600_000);
    const opening = opts.opening ?? 500_000;
    return (
      await db
        .insertInto("cashier_shifts")
        .values({
          store_id: store,
          device_id: device,
          opened_by: cashier,
          opening_cash: opening,
          business_date: date,
          opened_at: openedAt,
          ...(opts.open
            ? {}
            : { status: "closed", closed_by: cashier, closed_at: closedAt, expected_cash: opening, counted_cash: opening + (opts.diff ?? 0) }),
        })
        .returning(["id", "opened_at"])
        .executeTakeFirstOrThrow()
    );
  }

  interface ItemPlan {
    dish: { id: string; name: string; price: number };
    printedAfterMin?: number;
    voidAfterMin?: number;
    voidedBy?: string;
    qty?: number;
  }

  async function order(
    store: string,
    shiftRow: { id: string; opened_at: Date } | null,
    date: string,
    cashier: string | null,
    items: ItemPlan[],
    opts: { minute?: number; cancelled?: boolean; merchant?: string } = {},
  ) {
    orderSeq += 1;
    const base = new Date((shiftRow?.opened_at ?? new Date(`${date}T10:00:00+07:00`)).getTime() + (opts.minute ?? 30) * 60_000);
    const subtotal = items.filter((i) => i.voidAfterMin === undefined).reduce((sum, i) => sum + i.dish.price * (i.qty ?? 1), 0);
    const row = await db
      .insertInto("orders")
      .values({
        merchant_id: opts.merchant ?? a.merchant,
        store_id: store,
        source: shiftRow ? "console" : "qr_table",
        device_id: shiftRow ? ({ [a.tebet]: a.deviceTebet, [a.blokm]: a.deviceBlokm, [b.store]: b.device } as Record<string, string>)[store] : null,
        channel: "dine_in",
        business_date: date,
        order_no: `T-${orderSeq}`,
        subtotal,
        grand_total: subtotal,
        status: opts.cancelled ? "cancelled" : "completed",
        payment_status: opts.cancelled ? "unpaid" : "paid",
        created_by: cashier,
        shift_id: shiftRow?.id ?? null,
        placed_at: base,
        rounding_mode: "none",
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    for (const item of items) {
      await db
        .insertInto("order_items")
        .values({
          order_id: row.id,
          depth: 0,
          dish_id: item.dish.id,
          name_snapshot: item.dish.name,
          unit_price: item.dish.price,
          qty: item.qty ?? 1,
          line_total: item.dish.price * (item.qty ?? 1),
          kitchen_printed_at: item.printedAfterMin === undefined ? null : new Date(base.getTime() + item.printedAfterMin * 60_000),
          voided_at: item.voidAfterMin === undefined ? null : new Date(base.getTime() + item.voidAfterMin * 60_000),
          voided_by: item.voidAfterMin === undefined ? null : (item.voidedBy ?? cashier),
          void_reason: item.voidAfterMin === undefined ? null : "Tamu batal",
        })
        .execute();
    }
    return row.id;
  }

  async function discount(orderId: string, amount: number, appliedBy: string | null, promotion = false, approvalId: string | null = null) {
    const promo = promotion
      ? (await db.insertInto("promotions").values({ merchant_id: a.merchant, name: "Promo pagi", type: "percent", value: 10 }).returning("id").executeTakeFirst())?.id
      : null;
    await db.insertInto("order_discounts").values({ order_id: orderId, name: promotion ? "Promo pagi" : "Diskon manual", amount, applied_by: appliedBy, promotion_id: promo ?? null, reason: "Teman owner", approval_id: approvalId }).execute();
  }

  const device = (id: string, storeId: string, merchantId: string): CounterDevice => ({
    id, code: "POS-01", name: "Kasir 1", storeId, storeCode: "TEBET", storeName: "Tebet", timezone: "Asia/Jakarta",
    merchantId, merchantSlug: "nostro-test", merchantName: "Nostro",
  });
  const actor = (membershipId: string): CounterActor => ({
    sessionId: null, membershipId, userId: membershipId, fullName: "Rina", email: "rina@test.id", roleName: "Kasir", permissions: new Set(["shift.manage"]),
  });

  beforeAll(async () => {
    db = await freshDatabase();
    const merchant = async (slug: string) => {
      const id = (await db.insertInto("merchants").values({ name: slug, slug }).returning("id").executeTakeFirstOrThrow()).id;
      await db.insertInto("merchant_settings").values({ merchant_id: id }).execute();
      return id;
    };
    a.merchant = await merchant("nostro-test");
    [a.tebet, a.blokm] = (
      await db.insertInto("stores").values([{ merchant_id: a.merchant, code: "TEBET", name: "Tebet" }, { merchant_id: a.merchant, code: "BLOKM", name: "Blok M" }]).returning("id").execute()
    ).map((r) => r.id);
    for (const name of ["Rina", "Dewi", "Bayu", "Sari", "Agus"]) cashiers[name] = await member(a.merchant, name);
    a.owner = await member(a.merchant, "Jamal", { owner: true });
    a.made = await member(a.merchant, "Made");
    await db.insertInto("membership_stores").values({ merchant_id: a.merchant, membership_id: a.made, store_id: a.blokm }).execute();
    a.deviceTebet = (await db.insertInto("ordering_devices").values({ store_id: a.tebet, type: "console", code: "POS-01", name: "Kasir 1", status: "active" }).returning("id").executeTakeFirstOrThrow()).id;
    a.deviceBlokm = (await db.insertInto("ordering_devices").values({ store_id: a.blokm, type: "console", code: "POS-02", name: "Kasir 2", status: "active" }).returning("id").executeTakeFirstOrThrow()).id;
    a.printer = (await db.insertInto("printers").values({ store_id: a.tebet, name: "STRUK", role: "receipt", connection: "lan", address: "192.168.1.60" }).returning("id").executeTakeFirstOrThrow()).id;
    for (const [name, price] of DISHES) {
      a.dishes.push({ id: (await db.insertInto("dishes").values({ merchant_id: a.merchant, name, base_price: price }).returning("id").executeTakeFirstOrThrow()).id, name, price });
    }

    // Six weeks at Tebet, 1 Sep - 12 Oct: morning and evening shifts, four cashiers taking turns.
    const next = rng(152);
    const pickDish = () => a.dishes[Math.floor(next() * a.dishes.length)];
    const tebetCashiers = ["Rina", "Dewi", "Bayu", "Sari"];
    let turn = 0;
    for (let day = 0; day < 42; day += 1) {
      const date = new Date(Date.UTC(2026, 8, 1 + day)).toISOString().slice(0, 10);
      for (const hour of [7, 15]) {
        const cashier = cashiers[tebetCashiers[turn++ % 4]];
        const roll = next();
        const s = await shift(a.tebet, a.deviceTebet, cashier, date, hour, { diff: roll < 0.7 ? 0 : (next() < 0.5 ? -1 : 1) * Math.ceil(next() * 4) * 500 });
        for (let o = 0; o < 10; o += 1) {
          const items: ItemPlan[] = [{ dish: pickDish(), printedAfterMin: 1 }, { dish: pickDish(), printedAfterMin: 1 }];
          if (o === 0 && next() < 0.15) items.push({ dish: pickDish(), printedAfterMin: 1, voidAfterMin: 10 });
          if (o === 1 && next() < 0.3) items.push({ dish: pickDish(), voidAfterMin: 0 }); // fixed before the kitchen saw it
          const id = await order(a.tebet, s, date, cashier, items, { minute: 20 + o * 35 });
          if (o === 2 && next() < 0.3) await discount(id, 5000 + Math.floor(next() * 4) * 1000, cashier);
        }
      }
    }

    b.merchant = await merchant("kopi-lain");
    b.store = (await db.insertInto("stores").values({ merchant_id: b.merchant, code: "PUSAT", name: "Pusat" }).returning("id").executeTakeFirstOrThrow()).id;
    b.cashier = await member(b.merchant, "Tono");
    b.device = (await db.insertInto("ordering_devices").values({ store_id: b.store, type: "console", code: "POS-01", name: "Kasir", status: "active" }).returning("id").executeTakeFirstOrThrow()).id;
    b.dish = (await db.insertInto("dishes").values({ merchant_id: b.merchant, name: "Es Teh", base_price: 60000 }).returning("id").executeTakeFirstOrThrow()).id;
    const bs = await shift(b.store, b.device, b.cashier, "2026-10-13", 8, { diff: -200_000 });
    await order(b.store, bs, "2026-10-13", b.cashier, [{ dish: { id: b.dish, name: "Es Teh", price: 60000 }, printedAfterMin: 1, voidAfterMin: 5 }], { merchant: b.merchant });
  }, 120_000);

  afterAll(async () => {
    await db?.destroy();
  });

  let rinaShift = "";
  let dewiShift = "";
  let agusShift = "";

  it("backfills six weeks of history, oldest first, and flags almost none of the normal shifts", async () => {
    // The range plus its 28 days of history: 1 Sep - 12 Oct.
    const scored = await refreshShiftAnomalies(db, { merchantId: a.merchant, storeIds: null, from: "2026-09-29", to: "2026-10-13" });
    expect(scored).toBe(84);
    expect(await refreshShiftAnomalies(db, { merchantId: a.merchant, storeIds: null, from: "2026-10-13", to: "2026-10-13" })).toBe(0);
    const flagged = await db.selectFrom("shift_anomalies").select("shift_id").where("merchant_id", "=", a.merchant).where("flagged", "=", true).execute();
    expect(flagged).toEqual([]);
  });

  it("scores a shift when Counter closes it, from voids after printing, manual discounts and the cash count", async () => {
    const date = "2026-10-13";
    const rina = cashiers.Rina;
    const s = await shift(a.tebet, a.deviceTebet, rina, date, 7, { open: true, opening: 500_000 });
    rinaShift = s.id;
    const [kopi, americano, matcha, croissant, nasi] = a.dishes;
    // Normal sales.
    for (let o = 0; o < 9; o += 1) await order(a.tebet, s, date, rina, [{ dish: kopi, printedAfterMin: 1 }, { dish: croissant, printedAfterMin: 1 }], { minute: 15 + o * 30 });
    // Five dishes voided after the kitchen ticket.
    await order(a.tebet, s, date, rina, [{ dish: nasi, printedAfterMin: 1, voidAfterMin: 20 }, { dish: nasi, printedAfterMin: 1, voidAfterMin: 20 }, { dish: matcha, printedAfterMin: 1, voidAfterMin: 25 }], { minute: 60 });
    await order(a.tebet, s, date, rina, [{ dish: nasi, printedAfterMin: 2, voidAfterMin: 40 }, { dish: americano, printedAfterMin: 2, voidAfterMin: 40 }], { minute: 120, cancelled: true });
    // Voided in the 2-minute correction window, before the kitchen had it: no PIN, counted on its own (#301).
    await order(a.tebet, s, date, rina, [{ dish: kopi, printedAfterMin: 1 }, { dish: matcha, voidAfterMin: 0 }], { minute: 150 });
    // No kitchen ticket, but the bill was printed before the void.
    const billed = await order(a.tebet, s, date, rina, [{ dish: croissant }, { dish: kopi, voidAfterMin: 30 }], { minute: 180 });
    await db.insertInto("print_jobs").values({ store_id: a.tebet, printer_id: a.printer, type: "bill", order_id: billed, status: "printed", printed_at: new Date(s.opened_at.getTime() + 200 * 60_000) }).execute();
    // A guest's QR order Rina voided during her shift.
    await order(a.tebet, null, date, null, [{ dish: kopi, printedAfterMin: 1, voidAfterMin: 30, voidedBy: rina }], { minute: 200 });
    // Manual discounts count; a promo does not.
    const discounted = await order(a.tebet, s, date, rina, [{ dish: nasi, printedAfterMin: 1 }, { dish: nasi, printedAfterMin: 1 }], { minute: 240 });
    await discount(discounted, 60_000, rina);
    await discount(discounted, 9_600, null, true);

    const outcome = await runCommand(
      db,
      { commandId: randomUUID(), type: "shift.close", payload: { shiftId: s.id, countedCash: 415_000 } },
      { device: device(a.deviceTebet, a.tebet, a.merchant), actor: actor(rina), now: new Date("2026-10-13T14:30:00+07:00"), offline: false, deviceCreatedAt: null, syncRunId: null, orderBaseUrl: null },
    );
    expect(outcome.status).toBe("applied");

    const row = await db.selectFrom("shift_anomalies").selectAll().where("shift_id", "=", s.id).executeTakeFirstOrThrow();
    expect(row.flagged).toBe(true);
    expect(row.cashier_id).toBe(rina);
    expect(row.metrics).toMatchObject({
      voidAfterPrintCount: 7,
      voidAfterPrintValue: 48000 * 3 + 35000 + 25000 + 28000 * 2,
      voidInWindowCount: 1,
      voidInWindowValue: matcha.price,
      manualDiscountCount: 1,
      manualDiscountValue: 60_000,
      cashDifference: -85_000,
    });
    const reasons = row.reasons as { signal: string; text: string }[];
    // One slip fixed in the window is what the other cashiers do too: it adds nothing (#301).
    expect(reasons.map((r) => r.signal).sort()).toEqual(["cash_difference", "manual_discount", "void_after_print"]);
    expect(reasons.find((r) => r.signal === "void_after_print")!.text).toMatch(/^7 item dibatalkan setelah sampai di dapur atau tercetak: Rp260\.000, /);
    expect(reasons.find((r) => r.signal === "cash_difference")!.text).toMatch(/^Selisih kas kurang Rp85\.000 saat tutup shift\. Biasanya \(median 28 hari\) Rp0 di cabang ini dan Rp0 untuk kasir ini\.$/);
  });

  it("leaves a normal shift unflagged and flags a new store only for a large amount", async () => {
    const date = "2026-10-13";
    const dewi = await shift(a.tebet, a.deviceTebet, cashiers.Dewi, date, 15, { diff: -1000 });
    dewiShift = dewi.id;
    for (let o = 0; o < 10; o += 1) await order(a.tebet, dewi, date, cashiers.Dewi, [{ dish: a.dishes[o % 5], printedAfterMin: 1 }, { dish: a.dishes[(o + 2) % 5], printedAfterMin: 1 }], { minute: 20 + o * 30 });
    const agus = await shift(a.blokm, a.deviceBlokm, cashiers.Agus, date, 8, { diff: -60_000 });
    agusShift = agus.id;
    await order(a.blokm, agus, date, cashiers.Agus, [{ dish: a.dishes[0], printedAfterMin: 1 }], { minute: 30 });
    expect(await scoreShifts(db, a.merchant, [dewi.id, agus.id])).toBe(2);
    const rows = await db.selectFrom("shift_anomalies").select(["shift_id", "flagged", "reasons"]).where("shift_id", "in", [dewi.id, agus.id]).execute();
    expect(rows.find((r) => r.shift_id === dewi.id)!.flagged).toBe(false);
    const agusRow = rows.find((r) => r.shift_id === agus.id)!;
    expect(agusRow.flagged).toBe(true);
    expect((agusRow.reasons as { text: string }[])[0].text).toContain("Riwayat 28 hari belum cukup untuk dibandingkan");
  });

  it("lists flagged shifts for the daily summary, scoped by merchant and store", async () => {
    const all = await listFlaggedShifts(db, { merchantId: a.merchant, storeIds: null, from: "2026-10-13", to: "2026-10-13" });
    expect(all.map((f) => f.shiftId)).toEqual([rinaShift, agusShift]);
    // The daily summary (#153) calls without names: it never receives one.
    expect(all[0]).toMatchObject({ storeName: "Tebet", cashierName: null, businessDate: "2026-10-13", label: null });
    expect(all.every((f) => f.cashierName === null)).toBe(true);
    const named = await listFlaggedShifts(db, { merchantId: a.merchant, storeIds: null, from: "2026-10-13", to: "2026-10-13", withCashierName: true });
    expect(named.map((f) => f.cashierName)).toEqual(["Rina", "Agus"]);
    // No cashier name in the line the WhatsApp summary sends.
    expect(all[0].summary).toMatch(/^Tebet, shift 13 Okt 07\.00: item batal \d+,\d% \(biasanya \d+,\d%\); diskon manual .*; selisih kas kurang Rp85\.000 \(biasanya Rp0\)$/);
    expect(all[0].summary).not.toContain("Rina");
    expect(all[0].cashierId).toBe(cashiers.Rina);
    expect(all[0].reasons).toHaveLength(3);

    const blokm = await listFlaggedShifts(db, { merchantId: a.merchant, storeIds: [a.blokm], from: "2026-10-13", to: "2026-10-13" });
    expect(blokm.map((f) => f.shiftId)).toEqual([agusShift]);
    expect(await listFlaggedShifts(db, { merchantId: a.merchant, storeIds: [], from: "2026-10-13", to: "2026-10-13" })).toEqual([]);

    const other = await listFlaggedShifts(db, { merchantId: b.merchant, storeIds: null, from: "2026-10-13", to: "2026-10-13", withCashierName: true });
    expect(other.map((f) => f.cashierName)).toEqual(["Tono"]);

    // Names per store: a manager of Blok M gets Agus's name and no other (Hermes on #175).
    const perStore = await listFlaggedShifts(db, { merchantId: a.merchant, storeIds: null, from: "2026-10-13", to: "2026-10-13", withCashierName: [a.blokm] });
    expect(perStore.map((f) => [f.storeName, f.cashierName])).toEqual([["Tebet", null], ["Blok M", "Agus"]]);
  });

  it("filters by label in the query", async () => {
    const range = { merchantId: a.merchant, storeIds: null, from: "2026-10-13", to: "2026-10-13" };
    await db.updateTable("shift_anomalies").set({ label: "wajar", labeled_by: a.owner, labeled_at: new Date() }).where("shift_id", "=", agusShift).execute();
    expect((await listFlaggedShifts(db, { ...range, labeled: false })).map((f) => f.shiftId)).toEqual([rinaShift]);
    expect((await listFlaggedShifts(db, { ...range, labeled: true })).map((f) => f.shiftId)).toEqual([agusShift]);
    expect((await listFlaggedShifts(db, range)).map((f) => f.shiftId)).toEqual([rinaShift, agusShift]);
    await db.updateTable("shift_anomalies").set({ label: null, labeled_by: null, labeled_at: null }).where("shift_id", "=", agusShift).execute();
  });

  it("gives every cashier one number, the same on the list and the detail page", async () => {
    const numbers = await cashierNumbers(db, a.merchant, [cashiers.Agus, cashiers.Rina, b.cashier]);
    expect(numbers.has(b.cashier)).toBe(false);
    expect(numbers.get(cashiers.Rina)).not.toBe(numbers.get(cashiers.Agus));
    // Only people who opened a shift take a number (Hermes on #200): the five cashiers are 1 to 5, and
    // the owner and the Blok M manager, who never ran a till, take none.
    const all = await cashierNumbers(db, a.merchant, [...Object.values(cashiers), a.owner, a.made]);
    expect([...all.values()].sort()).toEqual([1, 2, 3, 4, 5]);
    expect(all.has(a.owner)).toBe(false);
    expect(all.has(a.made)).toBe(false);
    // Asked alone, on the detail page, a cashier keeps the number the list gave.
    expect(await cashierNumbers(db, a.merchant, [cashiers.Rina])).toEqual(new Map([[cashiers.Rina, numbers.get(cashiers.Rina)]]));
    expect(await cashierNumbers(db, a.merchant, [cashiers.Agus])).toEqual(new Map([[cashiers.Agus, numbers.get(cashiers.Agus)]]));
  });

  it("shows the transactions behind a shift, only inside the viewer's stores", async () => {
    expect(await shiftAnomalyDetail(db, { merchantId: a.merchant, storeIds: [a.blokm] }, rinaShift)).toBeNull();
    expect(await shiftAnomalyDetail(db, { merchantId: b.merchant, storeIds: null }, rinaShift)).toBeNull();
    const detail = (await shiftAnomalyDetail(db, { merchantId: a.merchant, storeIds: null }, rinaShift))!;
    expect(detail.voids).toHaveLength(8);
    expect(detail.voids.filter((v) => v.inWindow).map((v) => v.name)).toEqual(["Matcha Latte"]);
    expect(detail.voids.filter((v) => v.guestOrder)).toHaveLength(1);
    expect(detail.voids.every((v) => v.voidedBy === "Rina" && v.reason === "Tamu batal")).toBe(true);
    expect(detail.discounts).toEqual([expect.objectContaining({ amount: 60_000, appliedBy: "Rina", reason: "Teman owner" })]);
    expect(detail.cash).toEqual({ opening: 500_000, expected: 500_000, counted: 415_000, difference: -85_000 });
    expect(detail.closingNote).toBeNull();

    // The note Counter sends with the close, with who closed and when.
    await db.updateTable("cashier_shifts").set({ note: "Kurang Rp85.000, uang kembalian tertukar" }).where("id", "=", rinaShift).execute();
    const noted = (await shiftAnomalyDetail(db, { merchantId: a.merchant, storeIds: null }, rinaShift))!;
    expect(noted.closingNote).toEqual({ text: "Kurang Rp85.000, uang kembalian tertukar", byName: "Rina", at: noted.closedAt });
  });

  it("lets the owner label a shift, never one's own, and keeps the label on a recompute", async () => {
    const owner = { merchantId: a.merchant, storeIds: null, membershipId: a.owner, canLabel: true };
    await expect(labelShift(db, { ...owner, canLabel: false }, rinaShift, "wajar")).rejects.toThrow("tidak punya izin");
    await expect(labelShift(db, { ...owner, membershipId: cashiers.Rina }, rinaShift, "wajar")).rejects.toThrow("Shift Anda sendiri dinilai");
    await expect(labelShift(db, { ...owner, membershipId: a.made, storeIds: [a.blokm] }, rinaShift, "wajar")).rejects.toThrow("tidak ditemukan");
    await expect(labelShift(db, { ...owner, merchantId: b.merchant }, rinaShift, "wajar")).rejects.toThrow("tidak ditemukan");

    await labelShift(db, owner, rinaShift, "perlu_dicek", new Date("2026-10-14T09:00:00+07:00"));
    await refreshShiftAnomalies(db, { merchantId: a.merchant, storeIds: [a.tebet], from: "2026-10-13", to: "2026-10-13", recompute: true });
    const row = await db.selectFrom("shift_anomalies").select(["label", "labeled_by", "flagged"]).where("shift_id", "=", rinaShift).executeTakeFirstOrThrow();
    expect(row).toEqual({ label: "perlu_dicek", labeled_by: a.owner, flagged: true });
    expect((await shiftAnomalyDetail(db, { merchantId: a.merchant, storeIds: null }, rinaShift))!.selfLabeled).toBe(false);
  });

  it("lets the owner label their own shift as 'dinilai sendiri', and nobody else theirs (PM, one-outlet warung)", async () => {
    const own = await shift(a.blokm, a.deviceBlokm, a.owner, "2026-10-15", 8, { diff: -70_000 });
    await scoreShifts(db, a.merchant, [own.id]);
    const owner = { merchantId: a.merchant, storeIds: null, membershipId: a.owner, canLabel: true };
    await labelShift(db, owner, own.id, "wajar");
    const detail = (await shiftAnomalyDetail(db, { merchantId: a.merchant, storeIds: null }, own.id))!;
    expect(detail).toMatchObject({ label: "wajar", selfLabeled: true, labeledByName: "Jamal" });

    // A store manager with the labelling permission still may not label their own shift.
    const made = await shift(a.blokm, a.deviceBlokm, a.made, "2026-10-15", 15, { diff: -70_000 });
    await scoreShifts(db, a.merchant, [made.id]);
    await expect(labelShift(db, { ...owner, membershipId: a.made, storeIds: [a.blokm] }, made.id, "wajar")).rejects.toThrow("Shift Anda sendiri dinilai");
    // An inactive owner membership does not count as the owner.
    await db.updateTable("memberships").set({ status: "disabled" }).where("id", "=", a.owner).execute();
    await expect(labelShift(db, owner, own.id, "perlu_dicek")).rejects.toThrow("Shift Anda sendiri dinilai");
    await db.updateTable("memberships").set({ status: "active" }).where("id", "=", a.owner).execute();
  });

  it("relaxes a signal the owner keeps calling normal at that store", async () => {
    const date = "2026-10-14";
    const [kopi, americano, matcha] = a.dishes;
    const borderline = async (name: string, hour: number) => {
      const s = await shift(a.tebet, a.deviceTebet, cashiers[name], date, hour);
      for (let o = 0; o < 11; o += 1) await order(a.tebet, s, date, cashiers[name], [{ dish: kopi, printedAfterMin: 1 }, { dish: matcha, printedAfterMin: 1 }], { minute: 20 + o * 30 });
      await order(a.tebet, s, date, cashiers[name], [{ dish: kopi, printedAfterMin: 1, voidAfterMin: 10 }, { dish: americano, printedAfterMin: 1, voidAfterMin: 10 }], { minute: 300 });
      await scoreShifts(db, a.merchant, [s.id]);
      return s.id;
    };
    const first = await borderline("Bayu", 7);
    const second = await borderline("Sari", 9);
    const third = await borderline("Dewi", 11);
    for (const id of [first, second, third]) {
      const row = await db.selectFrom("shift_anomalies").select(["flagged", "reasons"]).where("shift_id", "=", id).executeTakeFirstOrThrow();
      expect(row.flagged).toBe(true);
      expect((row.reasons as { signal: string }[]).map((r) => r.signal)).toContain("void_after_print");
    }
    const owner = { merchantId: a.merchant, storeIds: null, membershipId: a.owner, canLabel: true };
    for (const id of [first, second, third]) await labelShift(db, owner, id, "wajar");

    const fourth = await borderline("Bayu", 15);
    const row = await db.selectFrom("shift_anomalies").select(["flagged", "reasons"]).where("shift_id", "=", fourth).executeTakeFirstOrThrow();
    expect((row.reasons as { signal: string }[]).map((r) => r.signal)).not.toContain("void_after_print");
    expect(row.flagged).toBe(false);
  });

  it("keeps the owner's warning thresholds with their history, and scores with them", async () => {
    const owner = { merchantId: a.merchant, storeIds: null, membershipId: a.owner, canLabel: true };
    await expect(setThresholds(db, { ...owner, canLabel: false }, { cash_difference: 100_000 })).rejects.toThrow("tidak punya izin");
    // #498: thresholds are merchant-wide, so a manager limited to one branch may not change them.
    await expect(setThresholds(db, { ...owner, storeIds: [a.blokm] }, { cash_difference: 100_000 })).rejects.toThrow("hanya mengelola toko tertentu");
    await expect(setThresholds(db, { ...owner, storeIds: [] }, { cash_difference: 100_000 })).rejects.toThrow("hanya mengelola toko tertentu");
    expect((await thresholdPanel(db, a.merchant)).history).toEqual([]);
    expect(() => parseThreshold("cash_difference", "500")).toThrow("Isi rupiah 1.000 sampai 5.000.000.");
    expect(() => parseThreshold("void_after_print", "2.5")).toThrow();
    expect(parseThreshold("cash_difference", "100.000")).toBe(100_000);

    const at = new Date("2026-10-15T09:00:00+07:00");
    expect(await setThresholds(db, owner, { cash_difference: 100_000, void_after_print: 2 }, at)).toEqual(["cash_difference"]);
    expect(await setThresholds(db, owner, { cash_difference: 100_000 }, at)).toEqual([]);
    const panel = await thresholdPanel(db, a.merchant);
    expect(panel.values).toEqual({ void_after_print: 2, manual_discount: 50_000, cash_difference: 100_000 });
    expect(panel.changed).toEqual({ void_after_print: false, manual_discount: false, cash_difference: true });
    expect(panel.history).toEqual([{ signal: "cash_difference", value: 100_000, previous: 20_000, changedByName: "Jamal", changedAt: at }]);
    expect((await thresholdPanel(db, b.merchant)).history).toEqual([]);

    // The change rescored the last 30 days in the same call: Agus's -Rp60.000 is now under the threshold.
    const list = () => listFlaggedShifts(db, { merchantId: a.merchant, storeIds: null, from: "2026-10-13", to: "2026-10-13" });
    expect((await list()).map((f) => f.shiftId)).toEqual([rinaShift]);
    const rina = await db.selectFrom("shift_anomalies").select(["label", "computed_at"]).where("shift_id", "=", rinaShift).executeTakeFirstOrThrow();
    expect(rina).toEqual({ label: "perlu_dicek", computed_at: at });

    const later = new Date("2026-10-15T10:00:00+07:00");
    expect(await setThresholds(db, owner, { cash_difference: null }, later)).toEqual(["cash_difference"]);
    const back = await thresholdPanel(db, a.merchant);
    expect(back.changed.cash_difference).toBe(false);
    expect(back.history[0]).toMatchObject({ signal: "cash_difference", value: null, previous: 100_000 });
    expect((await list()).map((f) => f.shiftId)).toEqual([rinaShift, agusShift]);
    // Shifts older than 30 days keep the score they had.
    const old = await db.selectFrom("shift_anomalies").select("computed_at").where("business_date", "<", sql<Date>`'2026-09-14'::date`).where("merchant_id", "=", a.merchant).execute();
    expect(old.length).toBeGreaterThan(0);
    expect(old.every((r) => r.computed_at.getTime() !== later.getTime())).toBe(true);
  });

  it("scores a shift with no business date by the local date it closed, and rows of older rules again", async () => {
    const s = await shift(a.blokm, a.deviceBlokm, cashiers.Agus, "2026-10-16", 8, { diff: 0 });
    await db.updateTable("cashier_shifts").set({ business_date: null }).where("id", "=", s.id).execute();
    await db.deleteFrom("shift_anomalies").where("shift_id", "=", s.id).execute();
    expect(await refreshShiftAnomalies(db, { merchantId: a.merchant, storeIds: [a.blokm], from: "2026-10-16", to: "2026-10-16" })).toBe(1);
    const row = await db.selectFrom("shift_anomalies").select(sql<string>`business_date::text`.as("d")).where("shift_id", "=", s.id).executeTakeFirstOrThrow();
    expect(row.d).toBe("2026-10-16");

    await db.updateTable("shift_anomalies").set({ rules_version: 0 }).where("shift_id", "=", agusShift).execute();
    expect(await refreshShiftAnomalies(db, { merchantId: a.merchant, storeIds: [a.blokm], from: "2026-10-16", to: "2026-10-16" })).toBe(1);
    const agus = await db.selectFrom("shift_anomalies").select("rules_version").where("shift_id", "=", agusShift).executeTakeFirstOrThrow();
    expect(agus.rules_version).toBeGreaterThan(0);

    // Rules 3 weigh manager-approved discounts (#158), 4 double-used vouchers (#145), 5 correction-window voids (#301): a shift scored under rules 2 is scored again.
    await db.updateTable("shift_anomalies").set({ rules_version: 2 }).where("shift_id", "=", agusShift).execute();
    expect(await refreshShiftAnomalies(db, { merchantId: a.merchant, storeIds: [a.blokm], from: "2026-10-16", to: "2026-10-16" })).toBe(1);
    expect((await db.selectFrom("shift_anomalies").select("rules_version").where("shift_id", "=", agusShift).executeTakeFirstOrThrow()).rules_version).toBe(RULES_VERSION);
  });

  it("counts voided portions, so one line of 8× Nasi Goreng after the kitchen ticket is judged (#191)", async () => {
    // QA's case: one line of 8 × Rp22.000 voided after its ticket printed, at a store without history.
    const nasi = { id: (await db.insertInto("dishes").values({ merchant_id: b.merchant, name: "Nasi Goreng", base_price: 22_000 }).returning("id").executeTakeFirstOrThrow()).id, name: "Nasi Goreng", price: 22_000 };
    const s = await shift(b.store, b.device, b.cashier, "2026-10-16", 8, { diff: -30_000 });
    await order(b.store, s, "2026-10-16", b.cashier, [{ dish: nasi, qty: 10, printedAfterMin: 1 }], { merchant: b.merchant, minute: 20 });
    await order(b.store, s, "2026-10-16", b.cashier, [{ dish: nasi, qty: 8, printedAfterMin: 1, voidAfterMin: 15 }], { merchant: b.merchant, minute: 60 });
    expect(await scoreShifts(db, b.merchant, [s.id])).toBe(1);
    const row = await db.selectFrom("shift_anomalies").select(["metrics", "reasons", "flagged", "rules_version"]).where("shift_id", "=", s.id).executeTakeFirstOrThrow();
    expect(row.metrics).toMatchObject({ voidAfterPrintCount: 8, voidAfterPrintValue: 176_000 });
    expect(row.flagged).toBe(true);
    const reasons = row.reasons as { signal: string; text: string }[];
    expect(reasons.map((r) => r.signal)).toEqual(["void_after_print"]);
    expect(reasons[0].text).toMatch(/^8 item dibatalkan setelah sampai di dapur atau tercetak: Rp176\.000, /);
    expect(row.rules_version).toBe(RULES_VERSION);
  });

  it("counts a void inside the 2-minute correction window, and one after it as after the kitchen, printer or not (#301)", async () => {
    const teh = { id: (await db.insertInto("dishes").values({ merchant_id: b.merchant, name: "Teh Tarik", base_price: 15_000 }).returning("id").executeTakeFirstOrThrow()).id, name: "Teh Tarik", price: 15_000 };
    const s = await shift(b.store, b.device, b.cashier, "2026-10-15", 8);
    // No kitchen printer: nothing is ever printed.
    await order(b.store, s, "2026-10-15", b.cashier, [{ dish: teh, qty: 4 }], { merchant: b.merchant, minute: 10 });
    // Fixed a minute after it was rung up: inside the window.
    await order(b.store, s, "2026-10-15", b.cashier, [{ dish: teh }, { dish: teh, qty: 2, voidAfterMin: 1 }], { merchant: b.merchant, minute: 30 });
    // Voided 5 minutes after: past the window, so after the kitchen although no ticket printed.
    await order(b.store, s, "2026-10-15", b.cashier, [{ dish: teh }, { dish: teh, voidAfterMin: 5 }], { merchant: b.merchant, minute: 60 });
    // Voided after one minute, but the kitchen had already started it.
    const started = await order(b.store, s, "2026-10-15", b.cashier, [{ dish: teh }, { dish: teh, voidAfterMin: 1 }], { merchant: b.merchant, minute: 90 });
    await db.updateTable("order_items").set({ preparing_at: s.opened_at }).where("order_id", "=", started).where("voided_at", "is not", null).execute();

    expect(await scoreShifts(db, b.merchant, [s.id])).toBe(1);
    const row = await db.selectFrom("shift_anomalies").select(["metrics"]).where("shift_id", "=", s.id).executeTakeFirstOrThrow();
    expect(row.metrics).toMatchObject({ voidAfterPrintCount: 2, voidAfterPrintValue: 30_000, voidInWindowCount: 2, voidInWindowValue: 30_000 });
    const detail = (await shiftAnomalyDetail(db, { merchantId: b.merchant, storeIds: null }, s.id))!;
    expect(detail.voids.map((v) => [v.qty, v.inWindow])).toEqual([[2, true], [1, false], [1, false]]);
  });

  it("files a void under the PIN gate's stored answer, not under times written on two clocks (review 5564827832 of #305)", async () => {
    const date = "2026-10-14";
    const kopi = { id: (await db.insertInto("dishes").values({ merchant_id: b.merchant, name: "Kopi Tubruk", base_price: 12_000 }).returning("id").executeTakeFirstOrThrow()).id, name: "Kopi Tubruk", price: 12_000 };
    const s = await shift(b.store, b.device, b.cashier, date, 8);
    await order(b.store, s, date, b.cashier, [{ dish: kopi, qty: 4 }], { merchant: b.merchant, minute: 10 });
    // A fast tablet: by the order's tablet time the void is 1 minute in, but the gate measured 10 and asked for a PIN.
    const fast = await order(b.store, s, date, b.cashier, [{ dish: kopi }, { dish: kopi, voidAfterMin: 1 }], { merchant: b.merchant, minute: 30 });
    // A slow tablet: by those times the void is 5 minutes in, but on one clock it was a slip fixed in 10 seconds.
    const slow = await order(b.store, s, date, b.cashier, [{ dish: kopi }, { dish: kopi, voidAfterMin: 5 }], { merchant: b.merchant, minute: 60 });
    for (const [orderId, afterKitchen] of [[fast, true], [slow, false]] as const) {
      const item = await db.selectFrom("order_items").select("id").where("order_id", "=", orderId).where("voided_at", "is not", null).executeTakeFirstOrThrow();
      await db
        .insertInto("order_item_voids")
        .values({ merchant_id: b.merchant, store_id: b.store, order_id: orderId, order_item_id: item.id, qty: 1, reason: "Tamu batal", after_kitchen: afterKitchen, voided_by: b.cashier })
        .execute();
    }
    expect(await scoreShifts(db, b.merchant, [s.id])).toBe(1);
    const row = await db.selectFrom("shift_anomalies").select(["metrics"]).where("shift_id", "=", s.id).executeTakeFirstOrThrow();
    expect(row.metrics).toMatchObject({ voidAfterPrintCount: 1, voidInWindowCount: 1 });
    const detail = (await shiftAnomalyDetail(db, { merchantId: b.merchant, storeIds: null }, s.id))!;
    expect(detail.voids.map((v) => [v.orderId, v.inWindow])).toEqual([[fast, false], [slow, true]]);
  });

  it("measures an older void with no stored answer from a scheduled order's release, not from when it was placed", async () => {
    const date = "2026-10-12";
    const roti = { id: (await db.insertInto("dishes").values({ merchant_id: b.merchant, name: "Roti Bakar", base_price: 18_000 }).returning("id").executeTakeFirstOrThrow()).id, name: "Roti Bakar", price: 18_000 };
    const s = await shift(b.store, b.device, b.cashier, date, 8);
    await order(b.store, s, date, b.cashier, [{ dish: roti, qty: 4 }], { merchant: b.merchant, minute: 10 });
    // Rung up for the evening and fixed 3 hours later, before its release: no event row, so the times decide.
    const preorder = await order(b.store, s, date, b.cashier, [{ dish: roti }, { dish: roti, voidAfterMin: 180 }], { merchant: b.merchant, minute: 30 });
    const placed = (await db.selectFrom("orders").select("placed_at").where("id", "=", preorder).executeTakeFirstOrThrow()).placed_at;
    await db.updateTable("orders").set({ scheduled_at: new Date(placed.getTime() + 8.5 * 3600_000), kitchen_release_at: new Date(placed.getTime() + 8 * 3600_000) }).where("id", "=", preorder).execute();
    expect(await scoreShifts(db, b.merchant, [s.id])).toBe(1);
    const row = await db.selectFrom("shift_anomalies").select(["metrics"]).where("shift_id", "=", s.id).executeTakeFirstOrThrow();
    expect(row.metrics).toMatchObject({ voidAfterPrintCount: 0, voidInWindowCount: 1 });

    // Past its planned release but never released (review 5565575954 of #305): still not in the kitchen.
    await db.updateTable("orders").set({ kitchen_release_at: new Date(placed.getTime() + 60 * 60_000) }).where("id", "=", preorder).execute();
    await scoreShifts(db, b.merchant, [s.id]);
    expect((await db.selectFrom("shift_anomalies").select("metrics").where("shift_id", "=", s.id).executeTakeFirstOrThrow()).metrics).toMatchObject({ voidAfterPrintCount: 0, voidInWindowCount: 1 });
    // Released an hour in, the void 3 hours in is past the window.
    await db.updateTable("orders").set({ kitchen_released_at: new Date(placed.getTime() + 60 * 60_000) }).where("id", "=", preorder).execute();
    await scoreShifts(db, b.merchant, [s.id]);
    expect((await db.selectFrom("shift_anomalies").select("metrics").where("shift_id", "=", s.id).executeTakeFirstOrThrow()).metrics).toMatchObject({ voidAfterPrintCount: 1, voidInWindowCount: 0 });
  });

  it("adds a little to the score only for a cashier whose window voids are far above the other cashiers' (#301)", async () => {
    const date = "2026-10-20";
    const [kopi, americano, matcha] = a.dishes;
    const s = await shift(a.tebet, a.deviceTebet, cashiers.Sari, date, 7);
    for (let o = 0; o < 10; o += 1) await order(a.tebet, s, date, cashiers.Sari, [{ dish: kopi, printedAfterMin: 1 }, { dish: matcha, printedAfterMin: 1 }], { minute: 20 + o * 30 });
    // Six dishes taken off within a minute: the others fix one now and then.
    const fixes = [kopi, americano, matcha, kopi, americano, matcha].map((dish) => ({ dish, voidAfterMin: 1 }));
    await order(a.tebet, s, date, cashiers.Sari, [{ dish: kopi, printedAfterMin: 1 }, ...fixes], { minute: 340 });
    await scoreShifts(db, a.merchant, [s.id]);
    const row = await db.selectFrom("shift_anomalies").select(["score", "flagged", "reasons", "metrics"]).where("shift_id", "=", s.id).executeTakeFirstOrThrow();
    expect(row.metrics).toMatchObject({ voidInWindowCount: 6, voidAfterPrintCount: 0 });
    const reasons = row.reasons as { signal: string; points: number; text: string }[];
    expect(reasons).toEqual([expect.objectContaining({ signal: "void_in_window", points: 15 })]);
    expect(reasons[0].text).toMatch(/^6 item dibatalkan dalam masa koreksi 2 menit, tanpa PIN: Rp176\.000, .* untuk kasir lain di cabang ini\.$/);
    // Lighter than a void after the kitchen: on its own it does not flag the shift.
    expect(row).toMatchObject({ score: 15, flagged: false });
  });

  it("counts a voucher used twice for the shift that was open when the late payment settled (#145)", async () => {
    // Rules 4 count member vouchers used twice (#145), rules 5 the correction-window voids (#301) and
    // rules 6 member vouchers repeated to one number at the till (#403), rules 7 numbers the cashier
    // gave to earning orders (#608), rules 8 numbers the cashier replaced (QA M1 on #610).
    expect(RULES_VERSION).toBe(8);
    // At Pusat (the second merchant), on a day of its own: a morning and an evening shift.
    const morning = await shift(b.store, b.device, b.cashier, "2026-10-17", 7);
    const evening = await shift(b.store, b.device, b.cashier, "2026-10-17", 15);
    const dish = { id: b.dish, name: "Es Teh", price: 60000 };
    const at = { merchant: b.merchant };
    // A guest's QR order (no shift) whose payment settled late at 10:00, after its voucher went to another order.
    const guest = await order(b.store, null, "2026-10-17", null, [{ dish, printedAfterMin: 1 }], at);
    // A counter order of the evening shift, paid online, the same way.
    const counter = await order(b.store, evening, "2026-10-17", b.cashier, [{ dish, printedAfterMin: 1 }], { ...at, minute: 30 });
    // A voucher on an order that kept it, not used twice.
    const kept = await order(b.store, morning, "2026-10-17", b.cashier, [{ dish, printedAfterMin: 1 }], { ...at, minute: 40 });
    await db
      .insertInto("order_discounts")
      .values([
        { order_id: guest, name: "Potongan 10rb", code: "AAAA-1111", amount: 10_000, reason: "Voucher member", crm_voucher_redemption_id: randomUUID(), double_used_at: new Date("2026-10-17T10:00:00+07:00") },
        { order_id: counter, name: "Potongan 5rb", code: "BBBB-2222", amount: 5_000, reason: "Voucher member", crm_voucher_redemption_id: randomUUID(), double_used_at: new Date("2026-10-17T16:00:00+07:00") },
        { order_id: kept, name: "Potongan 10rb", code: "CCCC-3333", amount: 10_000, reason: "Voucher member", crm_voucher_redemption_id: randomUUID(), double_used_at: null },
      ])
      .execute();
    expect(await scoreShifts(db, b.merchant, [morning.id, evening.id])).toBe(2);
    const rows = await db.selectFrom("shift_anomalies").select(["shift_id", "metrics", "reasons", "flagged"]).where("shift_id", "in", [morning.id, evening.id]).execute();
    const of = (id: string) => rows.find((r) => r.shift_id === id)!;
    expect(of(morning.id)).toMatchObject({ flagged: true, metrics: { voucherDoubleUseCount: 1, voucherDoubleUseValue: 10_000 } });
    expect(of(evening.id)).toMatchObject({ flagged: true, metrics: { voucherDoubleUseCount: 1, voucherDoubleUseValue: 5_000 } });
    expect((of(morning.id).reasons as { signal: string }[]).map((r) => r.signal)).toEqual(["voucher_double_use"]);

    const detail = await shiftAnomalyDetail(db, { merchantId: b.merchant, storeIds: null }, morning.id);
    expect(detail!.doubleUsedVouchers).toEqual([expect.objectContaining({ orderId: guest, name: "Potongan 10rb", amount: 10_000, guestOrder: true })]);
    // Never through another merchant.
    expect(await shiftAnomalyDetail(db, { merchantId: a.merchant, storeIds: null }, morning.id)).toBeNull();
    // With no shift open then: the next to open, else the last one before (review of #307).
    expect(await shiftForDoubleUse(db, b.merchant, guest, new Date("2026-10-17T06:00:00+07:00"))).toBe(morning.id);
    expect(await shiftForDoubleUse(db, b.merchant, guest, new Date("2026-10-17T23:30:00+07:00"))).toBe(evening.id);
    expect(await shiftForDoubleUse(db, b.merchant, counter, new Date("2026-10-17T08:00:00+07:00"))).toBe(evening.id);
    expect(await shiftForDoubleUse(db, a.merchant, guest, new Date("2026-10-17T10:00:00+07:00"))).toBeNull();
  });

  it("scores a shift again that rules 4 scored, so it carries the double-used voucher and the window voids (rules 5)", async () => {
    const date = "2026-10-19";
    const dish = { id: b.dish, name: "Es Teh", price: 60000 };
    const s = await shift(b.store, b.device, b.cashier, date, 8);
    const paid = await order(b.store, s, date, b.cashier, [{ dish, printedAfterMin: 1 }], { merchant: b.merchant, minute: 20 });
    // Two dishes taken off a minute after they were rung up: inside the correction window.
    await order(b.store, s, date, b.cashier, [{ dish }, { dish, qty: 2, voidAfterMin: 1 }], { merchant: b.merchant, minute: 50 });
    await db
      .insertInto("order_discounts")
      .values({ order_id: paid, name: "Potongan 10rb", code: "DDDD-4444", amount: 10_000, reason: "Voucher member", crm_voucher_redemption_id: randomUUID(), double_used_at: new Date(`${date}T09:00:00+07:00`) })
      .execute();
    expect(await scoreShifts(db, b.merchant, [s.id])).toBe(1);
    // As #307 left it: scored at rules 4, before the window voids were counted.
    await db
      .updateTable("shift_anomalies")
      .set({ rules_version: 4, metrics: sql`metrics - 'voidInWindowCount' - 'voidInWindowValue'` })
      .where("shift_id", "=", s.id)
      .execute();
    expect((await db.selectFrom("shift_anomalies").select("metrics").where("shift_id", "=", s.id).executeTakeFirstOrThrow()).metrics).not.toHaveProperty("voidInWindowCount");

    expect(await refreshShiftAnomalies(db, { merchantId: b.merchant, storeIds: [b.store], from: date, to: date })).toBe(1);
    const row = await db.selectFrom("shift_anomalies").select(["rules_version", "metrics", "reasons", "flagged"]).where("shift_id", "=", s.id).executeTakeFirstOrThrow();
    expect(row.rules_version).toBe(RULES_VERSION);
    expect(row.metrics).toMatchObject({ voucherDoubleUseCount: 1, voucherDoubleUseValue: 10_000, voidInWindowCount: 2, voidInWindowValue: 120_000, voidAfterPrintCount: 0 });
    expect((row.reasons as { signal: string }[]).map((r) => r.signal)).toContain("voucher_double_use");
    expect(row.flagged).toBe(true);
  });

  it("weighs a manual discount a manager approved with a PIN at half, and still counts it (#158)", async () => {
    // QA case for #158: the same Rp200.000 manual discount on two shifts of one branch, one of them
    // approved on the device. The stored numbers and the score must tell them apart.
    const date = "2026-10-20";
    const kopi = a.dishes[0];
    const approved = await shift(a.blokm, a.deviceBlokm, cashiers.Dewi, date, 8);
    const approvedOrder = await order(a.blokm, approved, date, cashiers.Dewi, [{ dish: kopi, qty: 10 }], { minute: 30 });
    const approval = await db
      .insertInto("manager_approvals")
      .values({
        merchant_id: a.merchant,
        store_id: a.blokm,
        device_id: a.deviceBlokm,
        action: "discount",
        order_id: approvedOrder,
        payload: { amount: 200_000 },
        reason: "Teman owner",
        requested_by: cashiers.Dewi,
        approved_by: a.made,
        created_at: new Date(`${date}T08:40:00+07:00`),
        expires_at: new Date(`${date}T08:45:00+07:00`),
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await discount(approvedOrder, 200_000, cashiers.Dewi, false, approval.id);

    const plain = await shift(a.blokm, a.deviceBlokm, cashiers.Sari, date, 16);
    const plainOrder = await order(a.blokm, plain, date, cashiers.Sari, [{ dish: kopi, qty: 10 }], { minute: 30 });
    await discount(plainOrder, 200_000, cashiers.Sari);

    expect(await scoreShifts(db, a.merchant, [approved.id, plain.id])).toBe(2);
    const rows = await db.selectFrom("shift_anomalies").select(["shift_id", "metrics", "reasons", "flagged"]).where("shift_id", "in", [approved.id, plain.id]).execute();
    const approvedRow = rows.find((r) => r.shift_id === approved.id)!;
    const plainRow = rows.find((r) => r.shift_id === plain.id)!;

    // The approval on the discount is what the score reads: the whole rupiah, and the part let through.
    expect(approvedRow.metrics).toMatchObject({ manualDiscountCount: 1, manualDiscountValue: 200_000, manualDiscountApprovedValue: 200_000 });
    expect(plainRow.metrics).toMatchObject({ manualDiscountCount: 1, manualDiscountValue: 200_000, manualDiscountApprovedValue: 0 });

    // Half of it (Rp100.000) is under the Rp150.000 a branch with no history is judged by; the same
    // discount with no approval is flagged in full.
    expect(approvedRow.flagged).toBe(false);
    expect((approvedRow.reasons as { signal: string }[]).map((r) => r.signal)).not.toContain("manual_discount");
    expect(plainRow.flagged).toBe(true);
    expect((plainRow.reasons as { signal: string }[]).map((r) => r.signal)).toContain("manual_discount");
  });

  it("never fails the shift close: a scoring error rolls back to its savepoint and the transaction goes on", async () => {
    await db.transaction().execute(async (trx) => {
      await scoreClosedShiftSafely(trx, a.merchant, "not-a-uuid");
      const still = await trx.selectFrom("shift_anomalies").select("shift_id").where("shift_id", "=", dewiShift).executeTakeFirst();
      expect(still?.shift_id).toBe(dewiShift);
    });
  });
});
