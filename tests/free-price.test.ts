import { describe, expect, it } from "vitest";
import { FREE_CONFIRM_MESSAGE, needsFreeConfirmation, typedPriceIsZero } from "@/lib/menu/free-price";

describe("Gratis? before a Rp0 price is saved", () => {
  const base = { price: 0, canPrice: true, confirmed: false };

  it("asks for a new item at Rp0 and for an item whose price becomes Rp0", () => {
    expect(needsFreeConfirmation(base)).toBe(true);
    expect(needsFreeConfirmation({ ...base, kind: "item", previousPrice: 25000 })).toBe(true);
  });

  it("does not ask once ticked, for a real price, or without the price permission", () => {
    expect(needsFreeConfirmation({ ...base, confirmed: true })).toBe(false);
    expect(needsFreeConfirmation({ ...base, price: 25000 })).toBe(false);
    expect(needsFreeConfirmation({ ...base, canPrice: false })).toBe(false);
  });

  it("does not ask again for an item that is already free, nor for a modifier", () => {
    expect(needsFreeConfirmation({ ...base, kind: "item", previousPrice: 0 })).toBe(false);
    expect(needsFreeConfirmation({ ...base, kind: "modifier", previousPrice: 6000 })).toBe(false);
  });

  it("reads a typed field as Rp0 only when it holds digits that make zero", () => {
    expect(["0", "0.000", "Rp 0"].map(typedPriceIsZero)).toEqual([true, true, true]);
    expect(["", "25.000", "10"].map(typedPriceIsZero)).toEqual([false, false, false]);
  });

  it("says what to tick, in the words on the checkbox", () => {
    expect(FREE_CONFIRM_MESSAGE).toContain("Gratis? Ya");
  });
});
