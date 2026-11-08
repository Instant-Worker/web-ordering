import { describe, expect, it } from "vitest";
import { checkStock, countDifference, formatQty, parseQty } from "@/lib/counter/stock-input";
import { closeBody, isLastChannel, switchable } from "@/lib/counter/store-controls";

describe("Stock in and out on Servana Kasir (KSR-06)", () => {
  it("reads a quantity with a comma or a point and up to three decimals", () => {
    expect(parseQty("12")).toBe("12");
    expect(parseQty(" 2,5 ")).toBe("2.5");
    expect(parseQty("0.125")).toBe("0.125");
    for (const bad of ["", "abc", "1.2345", "-3", "1,2,3", "1e3", "9999999999"]) expect(parseQty(bad)).toBeNull();
    expect(formatQty(2.5)).toBe("2,5");
  });

  it("never lets stock go below zero, and asks why for out and waste", () => {
    expect(checkStock("stock_in", "5", 0, "")).toEqual({ ok: true, qty: "5" });
    expect(checkStock("stock_out", "3", 3, "Dipakai sendiri")).toEqual({ ok: true, qty: "3" });
    expect(checkStock("stock_out", "4", 3, "Dipakai sendiri")).toMatchObject({ ok: false, message: expect.stringContaining("Stok hanya 3") });
    expect(checkStock("waste", "1", 3, " ")).toMatchObject({ ok: false, message: expect.stringContaining("alasan") });
    expect(checkStock("stock_in", "0", 3, "")).toMatchObject({ ok: false });
    expect(checkStock("stock_in", "dua", 3, "")).toMatchObject({ ok: false });
    // A count may be zero (the shelf is empty) and may be above or below the system.
    expect(checkStock("count", "0", 7, "")).toEqual({ ok: true, qty: "0" });
    expect(checkStock("count", "20", 7, "")).toEqual({ ok: true, qty: "20" });
  });

  it("shows the difference a count would record", () => {
    expect(countDifference("5", 7)).toBe(-2);
    expect(countDifference("7,5", 7)).toBe(0.5);
    expect(countDifference("7", 7)).toBe(0);
    expect(countDifference("x", 7)).toBeNull();
  });
});

describe("Opening, closing and channels on Servana Kasir (KSR-07)", () => {
  const config = {
    isPaused: false,
    pausedUntil: null,
    channels: [
      { channel: "takeaway" as const, isEnabled: true, paymentTiming: "pay_at_counter" },
      { channel: "dine_in" as const, isEnabled: false, paymentTiming: "open_bill" },
    ],
  };

  it("closes for a time or until it is opened again", () => {
    expect(closeBody(60, Date.parse("2026-11-08T10:00:00.000Z"))).toEqual({ isPaused: true, pausedUntil: "2026-11-08T11:00:00.000Z" });
    expect(closeBody(null, 0)).toEqual({ isPaused: true });
  });

  it("lists the channels in a fixed order and knows the last one that is on", () => {
    expect(switchable(config).map((c) => c.channel)).toEqual(["dine_in", "takeaway"]);
    expect(isLastChannel(config, "takeaway")).toBe(true);
    expect(isLastChannel(config, "dine_in")).toBe(false);
    expect(isLastChannel({ ...config, channels: config.channels.map((c) => ({ ...c, isEnabled: true })) }, "takeaway")).toBe(false);
  });
});
