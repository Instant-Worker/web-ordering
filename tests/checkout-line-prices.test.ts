import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { checkoutLineTotals } from "@/lib/ordering/checkout-lines";
import { getOrderingCopy } from "@/lib/ordering/copy";
import type { CartLine } from "@/types/ordering";

vi.mock("@/components/ordering/OrderProvider", () => ({ useUiVersion: () => "classic" as const, useOrder: () => ({ copy: getOrderingCopy("id"), locale: "id" }) }));
vi.mock("@/components/ordering/RouteTransition", () => ({ useMotionRouter: () => ({ push: () => {} }) }));
vi.mock("@/lib/ordering/snap", () => ({ openPayment: async () => {} }));

const { CheckoutItems } = await import("@/components/ordering/CheckoutExperience");
const copy = getOrderingCopy("id");

/*
 * Checkout's line prices (#389): QA changed Nasi Goreng from Rp22.000 to Rp25.000 while the guest was on
 * the cart page. The total came from the server (Rp25.000) but the line still read Rp22.000, from the
 * browser's cart. The lines now read the server's price for each line, and say when a price moved.
 */

const line = (id: string, name: string, price: number, quantity = 1): CartLine =>
  ({ id, menuItemId: `dish-${id}`, menuItemName: name, quantity, basePriceRupiah: price, selectedModifierOptions: [], note: "" }) as unknown as CartLine;
const lines = [line("a", "Nasi Goreng Kampung", 22_000), line("b", "Es Teh Manis", 6_000, 2)];

describe("checkout line totals", () => {
  it("take the server's price for each line when the quote is for this cart, and say a price moved", () => {
    expect(checkoutLineTotals(lines, { signature: "s1", totals: [25_000, 12_000] }, "s1")).toEqual({ totals: [25_000, 12_000], changed: true });
  });

  it("keep the cart's prices while there is no quote for this cart, and say nothing moved", () => {
    expect(checkoutLineTotals(lines, null, "s1")).toEqual({ totals: [22_000, 12_000], changed: false });
    // A quote for an older cart (another signature) or one without line prices is not used.
    expect(checkoutLineTotals(lines, { signature: "s0", totals: [25_000, 12_000] }, "s1")).toEqual({ totals: [22_000, 12_000], changed: false });
    expect(checkoutLineTotals(lines, { signature: "s1", totals: [25_000] }, "s1")).toEqual({ totals: [22_000, 12_000], changed: false });
  });

  it("say nothing moved when the server agrees with the cart", () => {
    expect(checkoutLineTotals(lines, { signature: "s1", totals: [22_000, 12_000] }, "s1").changed).toBe(false);
  });
});

describe("the checkout's item list", () => {
  it("shows the server's line price and a note that prices were updated", () => {
    const html = renderToStaticMarkup(createElement(CheckoutItems, { lines, totals: [25_000, 12_000], changed: true }));
    expect(html).toContain("Rp25.000");
    expect(html).not.toContain("Rp22.000");
    expect(html).toContain(copy.linePricesUpdated);
    expect(html).toContain('role="status"');
  });

  it("shows no note when nothing moved", () => {
    const html = renderToStaticMarkup(createElement(CheckoutItems, { lines, totals: [22_000, 12_000], changed: false }));
    expect(html).toContain("Rp22.000");
    expect(html).not.toContain(copy.linePricesUpdated ?? "never");
  });
});
