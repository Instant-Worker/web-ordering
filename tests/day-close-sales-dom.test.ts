// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { DaySales, type DaySalesFigures } from "@/components/counter/DayClose";
import { rupiah } from "@/components/counter/format";

/*
 * QA round 2, #451 (R-CTR-9-14). Penjualan bersih on the "Tutup hari" sheet is the day's grand totals,
 * which carry taxes, charges and rounding. The sheet showed only kotor and diskon above it, so the lines
 * did not add up. It now shows "Pajak & biaya" and "Pembulatan" as Studio's sales report does, and the
 * shown lines add up to bersih.
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const base: DaySalesFigures = {
  orderCount: 41,
  grossSales: 1_433_000,
  discountTotal: 60_467,
  chargeTotal: 11_880,
  roundingTotal: 45,
  netSales: 1_384_458,
  cancelledOrderCount: 0,
  voidItemCount: 0,
  voidAmount: 0,
};

describe("the day close sheet's sales lines (#451)", () => {
  let root: Root | null = null;
  afterEach(() => {
    act(() => root?.unmount());
    root = null;
    document.body.innerHTML = "";
  });
  function rows(figures: DaySalesFigures) {
    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    act(() => root!.render(createElement(DaySales, { figures })));
    return [...host.querySelectorAll("dl > div")].map((row) => [row.querySelector("dt")!.textContent, row.querySelector("dd")!.textContent]);
  }

  it("shows taxes and charges and the rounding, so kotor − diskon + pajak & biaya + pembulatan = bersih (QA's day)", () => {
    expect(rows(base)).toEqual([
      ["Pesanan", "41"],
      ["Penjualan kotor", rupiah(1_433_000)],
      ["Diskon", `−${rupiah(60_467)}`],
      ["Pajak & biaya", `+${rupiah(11_880)}`],
      ["Pembulatan", `+${rupiah(45)}`],
      ["Penjualan bersih", rupiah(1_384_458)],
    ]);
    expect(base.grossSales - base.discountTotal + base.chargeTotal + base.roundingTotal).toBe(base.netSales);
  });

  it("shows a rounding down as a minus, and leaves out lines that are zero", () => {
    expect(rows({ ...base, discountTotal: 0, chargeTotal: 0, roundingTotal: -30, grossSales: 100_030, netSales: 100_000 })).toEqual([
      ["Pesanan", "41"],
      ["Penjualan kotor", rupiah(100_030)],
      ["Pembulatan", `−${rupiah(30)}`],
      ["Penjualan bersih", rupiah(100_000)],
    ]);
  });
});
