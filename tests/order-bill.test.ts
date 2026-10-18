import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { OrderBill } from "@/components/ordering/OrderSuccessExperience";
import { formatIdr } from "@/lib/ordering/cart";
import { getOrderingCopy } from "@/lib/ordering/copy";
import { orderBillRows } from "@/lib/ordering/order-bill";

/*
 * The guest's "Pesanan diterima" and status screens show how the total adds up, as checkout did (#288):
 * QA saw Rp26.000 + Rp6.000 of items and was asked for Rp33.000 with no fee row.
 */

const id = getOrderingCopy("id");
const en = getOrderingCopy("en");
const rows = (order: Parameters<typeof orderBillRows>[0], copy = id) => orderBillRows(order, copy).map((r) => [r.label, r.amount]);

describe("the bill on a placed order", () => {
  it("names the flat fee that makes Rp32.000 of items a Rp33.000 total (the QA case)", () => {
    expect(rows({ subtotal: 32_000, discounts: [], charges: [{ name: "Biaya layanan", amount: 1_000, isInclusive: false }], roundingAmount: 0 })).toEqual([
      ["Subtotal", formatIdr(32_000)],
      ["Biaya layanan", formatIdr(1_000)],
    ]);
  });

  it("lists each discount, tax and charge in the server's order, then rounding, in the guest's language", () => {
    const order = {
      subtotal: 100_000,
      discounts: [
        { name: "Hemat pagi", code: null, amount: 10_000 },
        { name: "Member 5rb", code: "HEMAT5", amount: 5_000 },
      ],
      charges: [
        { name: "Service 5%", amount: 4_250, isInclusive: false },
        { name: "PB1 10%", amount: 8_925, isInclusive: false },
        { name: "PPN", amount: 1_000, isInclusive: true },
      ],
      roundingAmount: -75,
    };
    expect(rows(order)).toEqual([
      ["Subtotal", formatIdr(100_000)],
      ["Hemat pagi", `−${formatIdr(10_000)}`],
      ["Voucher: Member 5rb", `−${formatIdr(5_000)}`],
      ["Service 5%", formatIdr(4_250)],
      ["PB1 10%", formatIdr(8_925)],
      ["PPN (sudah termasuk)", formatIdr(1_000)],
      ["Pembulatan", `−${formatIdr(75)}`],
    ]);
    expect(rows(order, en).map(([label]) => label)).toEqual(["Subtotal", "Hemat pagi", en.discountRow("Member 5rb"), "Service 5%", "PB1 10%", "PPN (included)", "Rounding"]);
  });

  it("shows only the subtotal when nothing is added or taken off, and refuses a fractional rupiah", () => {
    expect(rows({ subtotal: 26_000, discounts: [], charges: [], roundingAmount: 0 })).toEqual([["Subtotal", formatIdr(26_000)]]);
    expect(() => rows({ subtotal: 26_000.5, discounts: [], charges: [], roundingAmount: 0 })).toThrow("integer rupiah");
  });

  it("renders the rows as a description list inside the success card", () => {
    const html = renderToStaticMarkup(
      createElement(OrderBill, { order: { subtotal: 32_000, discounts: [], charges: [{ name: "Biaya layanan", amount: 1_000, isInclusive: false }], roundingAmount: 100 }, copy: id }),
    );
    expect(html.startsWith('<dl class="success-card__bill">')).toBe(true);
    expect(html).toContain("<dt>Biaya layanan</dt>");
    expect(html).toContain(`<dt>Pembulatan</dt><dd>${formatIdr(100)}</dd>`);
  });
});
