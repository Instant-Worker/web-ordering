import { describe, expect, it } from "vitest";
import { boardAction, boardColumn, waitedMinutes, type BoardOrder } from "@/lib/counter/board";

const order = (over: Partial<BoardOrder> = {}): BoardOrder => ({
  status: "placed",
  paymentStatus: "paid",
  channel: "dine_in",
  tableSessionId: null,
  grandTotal: 32_000,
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

  it("never offers payment on a test order, which is only deleted (ADR-058)", () => {
    expect(boardAction(order({ paymentStatus: "pay_at_counter", isTest: true }), true)).toEqual({ kind: "kitchen", status: "preparing", label: "Mulai buat" });
  });

  it("counts whole minutes waited", () => {
    const placed = "2026-10-17T10:00:00Z";
    expect(waitedMinutes(placed, Date.parse("2026-10-17T10:00:59Z"))).toBe(0);
    expect(waitedMinutes(placed, Date.parse("2026-10-17T10:14:00Z"))).toBe(14);
    expect(waitedMinutes(null, Date.now())).toBe(0);
  });
});
