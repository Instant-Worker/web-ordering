// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ShiftSummary } from "@/lib/counter/types";

/*
 * Follow-up to #451 (review 5576174065 of #478). The shift screen showed "Penjualan bersih" with nothing
 * above it, though bersih carries taxes, charges and rounding. It now shows the same lines as the day
 * close sheet, in the same order: Penjualan kotor, Diskon, Pajak & biaya, Pembulatan, Penjualan bersih.
 */

vi.mock("@/components/counter/CounterProvider", () => ({ useCounter: () => ({}) }));
const { ShiftSales, shiftClosedNotices } = await import("@/components/counter/ShiftScreen");
const { rupiah } = await import("@/components/counter/format");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Figures = Pick<ShiftSummary, "orderCount" | "cancelledOrderCount" | "grossSales" | "discountTotal" | "chargeTotal" | "roundingTotal" | "salesTotal">;
const base: Figures = { orderCount: 3, cancelledOrderCount: 0, grossSales: 150_000, discountTotal: 15_000, chargeTotal: 14_850, roundingTotal: -50, salesTotal: 149_800 };

describe("the shift screen's sales lines (#451 follow-up)", () => {
  let root: Root | null = null;
  afterEach(() => {
    act(() => root?.unmount());
    root = null;
    document.body.innerHTML = "";
  });
  function rows(shift: Figures) {
    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    act(() => root!.render(createElement(ShiftSales, { shift })));
    return [...host.querySelectorAll("dl > div")].map((row) => [row.querySelector("dt")!.textContent, row.querySelector("dd")!.textContent]);
  }

  it("shows kotor, diskon, pajak & biaya and pembulatan above bersih, in the day sheet's order", () => {
    expect(rows(base)).toEqual([
      ["Pesanan", "3"],
      ["Penjualan kotor", rupiah(150_000)],
      ["Diskon", `−${rupiah(15_000)}`],
      ["Pajak & biaya", `+${rupiah(14_850)}`],
      ["Pembulatan", `−${rupiah(50)}`],
      ["Penjualan bersih", rupiah(149_800)],
    ]);
    expect(base.grossSales! - base.discountTotal! + base.chargeTotal! + base.roundingTotal!).toBe(base.salesTotal);
  });

  it("leaves out lines that are zero and keeps the cancelled count", () => {
    expect(rows({ ...base, cancelledOrderCount: 1, discountTotal: 0, chargeTotal: 0, roundingTotal: 0, salesTotal: 150_000 })).toEqual([
      ["Pesanan", "3"],
      ["Dibatalkan", "1"],
      ["Penjualan kotor", rupiah(150_000)],
      ["Penjualan bersih", rupiah(150_000)],
    ]);
  });

  it("shows only bersih when an older server sends no breakdown", () => {
    expect(rows({ orderCount: 3, salesTotal: 149_800 })).toEqual([
      ["Pesanan", "3"],
      ["Penjualan bersih", rupiah(149_800)],
    ]);
  });
});

describe("closing a shift (QA N2 on #607)", () => {
  it("says the close as a success, and a report that did not print as its own error", async () => {
    const rows: [string | null, { tone: string; text: string }[]][] = [
      [null, [{ tone: "success", text: "Shift ditutup." }]],
      [
        "Printer tidak tersambung.",
        [
          { tone: "success", text: "Shift ditutup." },
          { tone: "error", text: "Laporan tidak tercetak: Printer tidak tersambung." },
        ],
      ],
    ];
    for (const [printError, notices] of rows) expect(shiftClosedNotices("", printError), String(printError)).toEqual(notices);
    expect(shiftClosedNotices(" 2 voucher dikembalikan.", null)).toEqual([{ tone: "success", text: "Shift ditutup. 2 voucher dikembalikan." }]);
    const { readFileSync } = await import("node:fs");
    expect(readFileSync("src/components/counter/ShiftScreen.tsx", "utf8")).toContain("for (const notice of shiftClosedNotices(released, printError)) notify(notice.tone, notice.text);");
  });
});
