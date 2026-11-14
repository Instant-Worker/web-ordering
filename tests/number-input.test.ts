import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const { unformatNumber } = await import("@/lib/number-input");
const { parseRupiahAmount } = await import("@/server/payments/methods");

describe("Numbers typed by staff (#1411)", () => {
  it("reads thousands dots, spaces and Rp as before", () => {
    expect(unformatNumber("25000")).toBe("25000");
    expect(unformatNumber("25.000")).toBe("25000");
    expect(unformatNumber("Rp 25.000")).toBe("25000");
    expect(unformatNumber("rp. 1.250.000")).toBe("1250000");
    expect(unformatNumber("25 000")).toBe("25000");
    expect(unformatNumber("-1.000")).toBe("-1000");
  });

  it("keeps a decimal as typed, so the digits check refuses it instead of reading 2.5 as 25", () => {
    for (const raw of ["2.5", "0.5", "1.50", "1.5000", "10.00.5", "2,5"]) {
      expect(unformatNumber(raw)).not.toMatch(/^-?\d+$/);
    }
  });

  it("is refused by the fields that used to strip the dot", () => {
    expect(() => parseRupiahAmount("2.5", "Potongan")).toThrow();
    expect(parseRupiahAmount("2.500", "Potongan")).toBe(2500);
  });
});
