import { describe, expect, it } from "vitest";
import { formatPriceInput } from "@/lib/menu/price-input";

describe("formatPriceInput", () => {
  it("groups thousands and drops anything but digits", () => {
    expect(formatPriceInput("25000")).toBe("25.000");
    expect(formatPriceInput("Rp 25.000")).toBe("25.000");
    expect(formatPriceInput("007")).toBe("7");
    expect(formatPriceInput("")).toBe("");
  });

  it("keeps the biggest price that fits and refuses a 10-digit paste instead of cutting it short", () => {
    expect(formatPriceInput("999999999")).toBe("999.999.999");
    expect(formatPriceInput("1000000000")).toBeNull();
    expect(formatPriceInput("1.000.000.000")).toBeNull();
  });
});
