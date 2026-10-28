import { describe, expect, it } from "vitest";
import { paymentTag } from "@/components/counter/format";
import { actionName, boardAction, boardColumn, earlierDay, orderRef, waitedMinutes, type BoardOrder } from "@/lib/counter/board";

const order = (over: Partial<BoardOrder> = {}): BoardOrder => ({
  status: "placed",
  paymentStatus: "paid",
  channel: "dine_in",
  tableSessionId: null,
  grandTotal: 32_000,
  nothingDue: false,
  ...over,
});

describe("Counter order board", () => {
  it("asks for payment first on a pay-at-counter order, then cooks, readies and hands it over", () => {
    expect(boardAction(order({ paymentStatus: "pay_at_counter" }), true)).toEqual({ kind: "pay", label: "Terima bayar" });
    expect(boardAction(order(), true)).toEqual({ kind: "kitchen", status: "preparing", label: "Mulai buat" });
    expect(boardAction(order({ status: "preparing" }), true)).toEqual({ kind: "kitchen", status: "ready", label: "Siap" });
    expect(boardAction(order({ status: "ready" }), true)).toEqual({ kind: "kitchen", status: "served", label: "Sudah diantar" });
    expect(boardAction(order({ status: "ready", channel: "takeaway" }), true).label).toBe("Sudah diambil");
  });

  it("skips cooking when the store hides the Dibuat column", () => {
    expect(boardAction(order(), false)).toEqual({ kind: "kitchen", status: "ready", label: "Siap" });
    expect(boardColumn(order({ status: "preparing" }), false)).toBe("new");
    expect(boardColumn(order({ status: "preparing" }), true)).toBe("cooking");
    expect(boardColumn(order({ status: "ready" }), false)).toBe("ready");
  });

  it("never offers payment on a table bill or a guest still paying online", () => {
    expect(boardAction(order({ paymentStatus: "on_bill", tableSessionId: "s1" }), true).kind).toBe("kitchen");
    expect(boardAction(order({ status: "pending_payment", paymentStatus: "pending" }), true)).toEqual({ kind: "none", label: "Menunggu bayar online" });
  });

  it("never asks for payment on an order the server says owes nothing (#534)", () => {
    expect(boardAction(order({ paymentStatus: "pay_at_counter", grandTotal: 0, nothingDue: true }), true)).toEqual({ kind: "kitchen", status: "preparing", label: "Mulai buat" });
  });

  it("offers no payment on a Rp0 order when an older server sends no nothingDue (#564)", () => {
    const { nothingDue: _drop, ...older } = order({ paymentStatus: "pay_at_counter", grandTotal: 0 });
    expect(boardAction(older, true)).toEqual({ kind: "kitchen", status: "preparing", label: "Mulai buat" });
  });

  it("tags an order that owes nothing \"Tidak perlu bayar\", never \"Bayar di kasir\" or \"Lunas\" (#534)", () => {
    for (const paymentStatus of ["pay_at_counter", "on_bill", "paid"]) {
      expect(paymentTag({ paymentStatus, nothingDue: true })).toEqual({ label: "Tidak perlu bayar", tone: "ok" });
    }
    expect(paymentTag({ paymentStatus: "pay_at_counter", nothingDue: false })).toEqual({ label: "Bayar di kasir", tone: "warn" });
    expect(paymentTag({ paymentStatus: "paid", nothingDue: false })).toEqual({ label: "Lunas", tone: "ok" });
    expect(paymentTag({ paymentStatus: "mystery", nothingDue: false })).toEqual({ label: "mystery", tone: "" });
  });

  it("never offers payment on a test order, which is only deleted (ADR-058)", () => {
    expect(boardAction(order({ paymentStatus: "pay_at_counter", isTest: true }), true)).toEqual({ kind: "kitchen", status: "preparing", label: "Mulai buat" });
  });

  it("counts whole minutes waited", () => {
    const placed = "2026-10-17T10:00:00Z";
    expect(waitedMinutes(placed, Date.parse("2026-10-17T10:00:59Z"))).toBe(0);
    expect(waitedMinutes(placed, Date.parse("2026-10-17T10:14:00Z"))).toBe(14);
    expect(waitedMinutes(null, Date.now())).toBe(0);
  });

  it("names the day of an order from an earlier business day, and nothing for today's", () => {
    expect(earlierDay("2026-10-18", "2026-10-18")).toBeNull();
    expect(earlierDay("2026-10-17", "2026-10-18")).toBe("Kemarin");
    expect(earlierDay("2026-10-16", "2026-10-18")).toBe("16 Okt");
    // Across a month and a year boundary.
    expect(earlierDay("2026-09-30", "2026-10-01")).toBe("Kemarin");
    expect(earlierDay("2025-12-31", "2026-01-01")).toBe("Kemarin");
    expect(earlierDay("2025-12-30", "2026-01-01")).toBe("30 Des 2025");
    // A missing or malformed date shows no day rather than a wrong one.
    expect(earlierDay(undefined, "2026-10-18")).toBeNull();
    expect(earlierDay("2026-10-17", undefined)).toBeNull();
    expect(earlierDay("bukan tanggal", "2026-10-18")).toBeNull();
    expect(earlierDay("2026-10-19", "2026-10-18")).toBeNull();
  });

  it("tells yesterday's A001 from today's in the toast and in each button's accessible name", () => {
    expect(orderRef("A001", null)).toBe("A001");
    expect(orderRef("A001", "Kemarin")).toBe("A001 kemarin");
    expect(orderRef("A001", "16 Okt")).toBe("A001 tanggal 16 Okt");
    expect(actionName("Mulai buat", "A001", null)).toBe("Mulai buat pesanan A001");
    expect(actionName("Siap", "A001", "Kemarin")).toBe("Siap pesanan A001 kemarin");
    expect(actionName("Terima bayar", "A002", "16 Okt")).toBe("Terima bayar pesanan A002 tanggal 16 Okt");
    const names = ["A001", "A002", "A003"].map((no) => actionName(boardAction(order(), true).label, no, null));
    expect(new Set(names).size).toBe(3);
  });
});
