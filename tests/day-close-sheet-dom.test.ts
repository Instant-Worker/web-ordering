// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { DayPayments, type DayPayment } from "@/components/counter/DayClose";
import { rupiah } from "@/components/counter/format";

/*
 * The "Tutup hari" sheet's payments (review 5566422224 of #353). The day report carries what went back
 * per way of paying (`refundAmount`, 0071: a cash refund on the day of the drawer that gave it); the sheet
 * shows it under the method, as the shift screen does, and a method with only refunds that day has no
 * "(0) Rp0" line.
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("the day close sheet's payments", () => {
  let root: Root | null = null;
  afterEach(() => {
    act(() => root?.unmount());
    root = null;
    document.body.innerHTML = "";
  });

  function show(payments: DayPayment[], refundTotal: number, refundCount = refundTotal ? 1 : 0) {
    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    act(() => root!.render(createElement(DayPayments, { payments, refundTotal, refundCount })));
    return [...host.querySelectorAll("dl > div")].map((row) => [row.querySelector("dt")!.textContent, row.querySelector("dd")!.textContent]);
  }

  it("shows what went back under its method and what it kept, and the day's total given back with its count", () => {
    const rows = show(
      [
        { method: "cash_at_counter", name: "Tunai", count: 3, amount: 122_000, refundAmount: 20_000 },
        { method: "qris", name: "QRIS", count: 1, amount: 45_000, refundAmount: 0 },
      ],
      20_000,
      2,
    );
    expect(rows).toEqual([
      ["Tunai (3)", rupiah(122_000)],
      ["Tunai dikembalikan", `−${rupiah(20_000)}`],
      ["Tunai bersih", rupiah(102_000)],
      ["QRIS (1)", rupiah(45_000)],
      ["Uang dikembalikan (2)", `−${rupiah(20_000)}`],
    ]);
  });

  it("shows a method with only refunds today as what went back, with no zero line", () => {
    // A cash refund today for yesterday's payment, on a day nobody paid in cash.
    const rows = show(
      [
        { method: "qris", name: "QRIS", count: 2, amount: 90_000, refundAmount: 0 },
        { method: "cash_at_counter", name: "Tunai", count: 0, amount: 0, refundAmount: 15_000 },
      ],
      15_000,
    );
    expect(rows).toEqual([
      ["QRIS (2)", rupiah(90_000)],
      ["Tunai dikembalikan", `−${rupiah(15_000)}`],
      // Nothing came in as cash today, so what cash kept today is below zero.
      ["Tunai bersih", rupiah(-15_000)],
      ["Uang dikembalikan (1)", `−${rupiah(15_000)}`],
    ]);
    expect(document.body.textContent).not.toContain("(0)");
  });

  it("adds nothing when nothing went back, and nothing at all without payments", () => {
    expect(show([{ method: "qris", name: "QRIS", count: 1, amount: 45_000, refundAmount: 0 }], 0)).toEqual([["QRIS (1)", rupiah(45_000)]]);
    act(() => root?.unmount());
    expect(show([], 0)).toEqual([]);
    expect(document.querySelector("h3")).toBeNull();
  });
});
