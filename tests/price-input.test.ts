import { describe, expect, it } from "vitest";
import { formatPriceInput } from "@/lib/menu/price-input";

describe("formatPriceInput", () => {
  it("groups thousands and drops anything but digits", () => {
    expect(formatPriceInput("25000")).toBe("25.000");
    expect(formatPriceInput("Rp 25.000")).toBe("25.000");
    expect(formatPriceInput("007")).toBe("7");
    expect(formatPriceInput("")).toBe("");
  });

  it("keeps the biggest price the server takes and refuses a bigger one instead of cutting it short", () => {
    expect(formatPriceInput("100000000")).toBe("100.000.000");
    // The field and the server share one limit, Rp100.000.000 (#422).
    expect(formatPriceInput("100000001")).toBeNull();
    expect(formatPriceInput("999999999")).toBeNull();
    expect(formatPriceInput("1000000000")).toBeNull();
    expect(formatPriceInput("1.000.000.000")).toBeNull();
  });
});
