import { describe, expect, it } from "vitest";
import { readStorePriceForm } from "@/lib/menu/store-price-form";

const form = (entries: [string, string][]) => {
  const data = new FormData();
  for (const [k, v] of entries) data.append(k, v);
  return data;
};

describe("per-store price form (#188)", () => {
  it("applies one price and availability to every channel of a store in 'all' mode", () => {
    const rows = readStorePriceForm(
      form([
        ["row", "s1:dine_in"],
        ["row", "s1:takeaway"],
        ["mode:s1", "all"],
        ["price:s1", "22.000"],
        ["available:s1", "on"],
        // Left over from the per-channel rows before switching back; ignored.
        ["price:s1:takeaway", "99000"],
      ]),
    );
    expect(rows).toEqual([
      { storeId: "s1", channel: "dine_in", priceText: "22.000", isAvailable: true, freeConfirmed: false },
      { storeId: "s1", channel: "takeaway", priceText: "22.000", isAvailable: true, freeConfirmed: false },
    ]);
  });

  it("keeps per-channel rows for a store in 'channel' mode, next to a store in 'all' mode", () => {
    const rows = readStorePriceForm(
      form([
        ["row", "s1:dine_in"],
        ["row", "s1:takeaway"],
        ["row", "s2:dine_in"],
        ["mode:s1", "channel"],
        ["price:s1:dine_in", "20000"],
        ["available:s1:dine_in", "on"],
        ["price:s1:takeaway", ""],
        ["mode:s2", "all"],
        ["price:s2", ""],
      ]),
    );
    expect(rows).toEqual([
      { storeId: "s1", channel: "dine_in", priceText: "20000", isAvailable: true, freeConfirmed: false },
      { storeId: "s1", channel: "takeaway", priceText: "", isAvailable: false, freeConfirmed: false },
      { storeId: "s2", channel: "dine_in", priceText: "", isAvailable: false, freeConfirmed: false },
    ]);
  });

  it("reads Gratis? per channel row, or once for a store whose one price covers all channels (#433)", () => {
    const rows = readStorePriceForm(
      form([
        ["row", "s1:dine_in"],
        ["row", "s1:takeaway"],
        ["row", "s2:dine_in"],
        ["row", "s2:takeaway"],
        ["mode:s1", "channel"],
        ["price:s1:dine_in", "0"],
        ["price:s1:takeaway", "0"],
        ["confirmFree:s1:dine_in", "on"],
        // A store-wide tick does not count for a store set per channel.
        ["confirmFree:s1", "on"],
        ["mode:s2", "all"],
        ["price:s2", "0"],
        ["confirmFree:s2", "on"],
      ]),
    );
    expect(rows?.map((r) => [r.storeId, r.channel, r.freeConfirmed])).toEqual([
      ["s1", "dine_in", true],
      ["s1", "takeaway", false],
      ["s2", "dine_in", true],
      ["s2", "takeaway", true],
    ]);
  });

  it("refuses a malformed row key", () => {
    expect(readStorePriceForm(form([["row", "s1"]]))).toBeNull();
    expect(readStorePriceForm(form([["row", "s1:dine_in:x"]]))).toBeNull();
  });
});
