import { describe, expect, it } from "vitest";
import { showsThanks } from "@/lib/counter/customer-display";

describe("Customer display thank-you (#1393)", () => {
  it("says thanks as soon as the bill is paid, while the paid sheet still holds the cart", () => {
    expect(showsThanks(8_000, 1, true)).toBe(true);
  });
  it("says thanks once the cart is emptied, and follows the cart again when the thanks ends", () => {
    expect(showsThanks(8_000, 0, false)).toBe(true);
    expect(showsThanks(null, 0, false)).toBe(false);
  });
  it("shows a new cart, not the old thanks, when the cashier starts the next sale", () => {
    expect(showsThanks(8_000, 2, false)).toBe(false);
  });
});
