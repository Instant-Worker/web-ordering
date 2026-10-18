import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { OrderBill } from "@/components/ordering/OrderSuccessExperience";
import { formatIdr } from "@/lib/ordering/cart";
import { getOrderingCopy } from "@/lib/ordering/copy";
import { orderBill, quoteBillInput, signedIdr, type OrderBillInput } from "@/lib/ordering/order-bill";
import { computeOrderTotals, type ChargeRuleInput } from "@/server/pricing/order-pricing";

/*
 * The guest's checkout, "Pesanan diterima" and status screens show how the total adds up (#288): QA
 * saw Rp26.000 + Rp6.000 of items and was asked for Rp33.000 with no fee row. The rows must add up to
 * the total, so a charge already inside the prices is listed apart (review of #291).
 */

const id = getOrderingCopy("id");
const en = getOrderingCopy("en");
const pairs = (rows: { label: string; amount: string }[]) => rows.map((r) => [r.label, r.amount]);
/** The rupiah a row shows, signed, so the rows can be added up. */
const rupiahOf = (amount: string) => (amount.startsWith("−") ? -1 : 1) * Number(amount.replace(/\D/g, ""));
const rule = (code: string, name: string, rate: string, isInclusive: boolean, sequence: number): ChargeRuleInput => ({
  ruleId: null, type: "tax", code, name, sequence, base: "after_discount", rate, fixedAmount: null, isInclusive, exemptTaxCategoryIds: null, rounding: "round",
});

describe("the bill on an order", () => {
  it("names the flat fee that makes Rp32.000 of items a Rp33.000 total (the QA case)", () => {
    const bill = orderBill({ subtotal: 32_000, discounts: [], charges: [{ name: "Biaya layanan", amount: 1_000, isInclusive: false }], roundingAmount: 0 }, id);
    expect(pairs(bill.rows)).toEqual([["Subtotal", formatIdr(32_000)], ["Biaya layanan", formatIdr(1_000)]]);
    expect(bill.included).toEqual([]);
  });

  it("adds up to the total the pricing engine computes, with an inclusive tax listed apart", () => {
    // Hermes's case: 100.000 of items, 15.000 off, 5% service added, 11% PPN inside the prices, nearest 100.
    const totals = computeOrderTotals({
      lines: [{ lineTotal: 100_000, taxCategoryId: null }],
      discount: 15_000,
      rules: [rule("service", "Service 5%", "5.000", false, 1), rule("ppn", "PPN 11%", "11.000", true, 2)],
      rounding: "nearest_100",
    });
    const order: OrderBillInput = { subtotal: totals.subtotal, discounts: [{ name: "Hemat", code: null, amount: totals.discountTotal }], charges: totals.charges, roundingAmount: totals.roundingAmount };
    const bill = orderBill(order, id);
    expect(bill.rows.reduce((sum, row) => sum + rupiahOf(row.amount), 0)).toBe(totals.grandTotal);
    expect(bill.rows.map((row) => row.label)).not.toContain("PPN 11% (sudah termasuk)");
    expect(pairs(bill.included)).toEqual([["PPN 11% (sudah termasuk)", formatIdr(totals.charges.find((c) => c.isInclusive)!.amount)]]);
  });

  it("lists each discount, added charge and rounding in the server's order, in the guest's language", () => {
    const order = {
      subtotal: 100_000,
      discounts: [{ name: "Hemat pagi", code: null, amount: 10_000 }, { name: "Member 5rb", code: "HEMAT5", amount: 5_000 }],
      charges: [{ name: "Service 5%", amount: 4_250, isInclusive: false }, { name: "PB1 10%", amount: 8_925, isInclusive: false }, { name: "PPN", amount: 1_000, isInclusive: true }],
      roundingAmount: -75,
    };
    const bill = orderBill(order, id);
    expect(pairs(bill.rows)).toEqual([
      ["Subtotal", formatIdr(100_000)],
      ["Hemat pagi", `−${formatIdr(10_000)}`],
      ["Voucher: Member 5rb", `−${formatIdr(5_000)}`],
      ["Service 5%", formatIdr(4_250)],
      ["PB1 10%", formatIdr(8_925)],
      ["Pembulatan", `−${formatIdr(75)}`],
    ]);
    expect(pairs(bill.included)).toEqual([["PPN (sudah termasuk)", formatIdr(1_000)]]);
    // 100.000 − 10.000 − 5.000 + 4.250 + 8.925 − 75.
    expect(bill.rows.reduce((sum, row) => sum + rupiahOf(row.amount), 0)).toBe(98_100);
    const english = orderBill(order, en);
    expect(english.rows.map((r) => r.label)).toEqual(["Subtotal", "Hemat pagi", en.discountRow("Member 5rb"), "Service 5%", "PB1 10%", "Rounding"]);
    expect(english.included.map((r) => r.label)).toEqual(["PPN (included)"]);
  });

  it("signs rounding the same way on every screen", () => {
    expect(signedIdr(-75)).toBe(`−${formatIdr(75)}`);
    expect(signedIdr(50)).toBe(formatIdr(50));
    expect(orderBill({ subtotal: 1_000, charges: [], roundingAmount: 50 }, id).rows.at(-1)).toMatchObject({ label: "Pembulatan", amount: formatIdr(50) });
  });

  it("leaves out a Rp0 discount and a Rp0 charge alike, added or included", () => {
    const bill = orderBill(
      {
        subtotal: 30_000,
        discounts: [{ name: "Promo nol", code: null, amount: 0 }],
        charges: [
          { name: "Biaya layanan", amount: 0, isInclusive: false },
          { name: "PPN 11%", amount: 0, isInclusive: true },
          { name: "PB1 10%", amount: 3_000, isInclusive: false },
        ],
        roundingAmount: 0,
      },
      id,
    );
    expect(pairs(bill.rows)).toEqual([
      ["Subtotal", formatIdr(30_000)],
      ["PB1 10%", formatIdr(3_000)],
    ]);
    expect(bill.included).toEqual([]);
  });

  it("builds checkout's rows from its quote: promos, then the member's voucher", () => {
    const input = quoteBillInput({
      subtotal: 60_000,
      discounts: [{ name: "Promo pagi", amount: 6_000 }],
      discount: { code: "HEMAT5", name: "Member 5rb", amount: 5_000 },
      charges: [{ name: "PB1 10%", amount: 4_900, isInclusive: false }],
      roundingAmount: 0,
    });
    expect(pairs(orderBill(input, id).rows)).toEqual([
      ["Subtotal", formatIdr(60_000)],
      ["Promo pagi", `−${formatIdr(6_000)}`],
      ["Voucher: Member 5rb", `−${formatIdr(5_000)}`],
      ["PB1 10%", formatIdr(4_900)],
    ]);
  });

  it("does not throw on a payload from an older server without discounts or charges, nor accept a fractional rupiah", () => {
    expect(pairs(orderBill({ subtotal: 26_000, roundingAmount: 0 }, id).rows)).toEqual([["Subtotal", formatIdr(26_000)]]);
    expect(pairs(orderBill({ subtotal: 26_000, discounts: null, charges: null, roundingAmount: 0 }, id).rows)).toEqual([["Subtotal", formatIdr(26_000)]]);
    expect(() => orderBill({ subtotal: 26_000.5, roundingAmount: 0 }, id)).toThrow("integer rupiah");
  });

  it("renders the rows, then the total, then what is already included", () => {
    const html = renderToStaticMarkup(
      createElement(OrderBill, {
        order: { subtotal: 32_000, discounts: [], charges: [{ name: "Biaya layanan", amount: 1_000, isInclusive: false }, { name: "PPN", amount: 3_000, isInclusive: true }], roundingAmount: 100, grandTotal: 33_100 },
        copy: id,
        totalLabel: "Bayar di kasir",
      }),
    );
    expect(html.startsWith('<dl class="success-card__bill">')).toBe(true);
    expect(html).toContain(`<dt>Pembulatan</dt><dd>${formatIdr(100)}</dd>`);
    const total = html.indexOf(`<span>Bayar di kasir</span><strong>${formatIdr(33_100)}</strong>`);
    const included = html.indexOf("<dt>PPN (sudah termasuk)</dt>");
    expect(total).toBeGreaterThan(html.indexOf("<dt>Biaya layanan</dt>"));
    expect(included).toBeGreaterThan(total);
    expect(html).toContain('class="success-card__bill success-card__bill--included"');
  });
});
