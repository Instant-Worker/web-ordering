import { describe, expect, it } from "vitest";
import { lineAmount, optionLines, type PricedLine } from "@/components/counter/format";

const line = (name: string, lineTotal: number, options: PricedLine[] = [], extra: Partial<PricedLine> = {}): PricedLine => ({
  name,
  qty: 1,
  lineTotal,
  voided: false,
  options,
  ...extra,
});

describe("Counter order lines", () => {
  // Bayu's order (r1-baseline): Nasi Goreng Rp22.000 with Pedas and Telur +Rp4.000, Es Teh Rp6.000, total Rp32.000.
  const rice = line("Nasi Goreng Kampung", 22_000, [line("Pedas", 0), line("Telur", 4_000)]);
  const tea = line("Es Teh Manis", 6_000);

  it("prices a line with its customizations, so the lines add up to the order", () => {
    expect(lineAmount(rice)).toBe(26_000);
    expect(lineAmount(rice) + lineAmount(tea)).toBe(32_000);
  });

  it("counts nested customizations and nothing for a voided line", () => {
    const set = line("Paket", 30_000, [line("Minuman", 0, [line("Es Kopi", 5_000, [line("Extra shot", 3_000)])])]);
    expect(lineAmount(set)).toBe(38_000);
    expect(lineAmount({ ...tea, voided: true })).toBe(0);
  });

  it("lists each customization with its extra price", () => {
    expect(optionLines(rice.options)).toEqual([
      { label: "Pedas", extra: 0 },
      { label: "Telur", extra: 4_000 },
    ]);
    expect(optionLines([line("Minuman", 0, [line("Es Kopi", 5_000, [], { qty: 2 })])])).toEqual([
      { label: "Minuman", extra: 0 },
      { label: "Minuman › 2× Es Kopi", extra: 5_000 },
    ]);
  });
});
