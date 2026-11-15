import { describe, expect, it } from "vitest";
import { CASHAC_REQUIRED_MESSAGE, applyPayChannelSettings, orderGuestChannels, PAY_CHANNELS, guestPayChannels, mergePayChannels, payChannelProblem, type PayChannel, type PayChannelSetting } from "@/lib/payments/pay-channels";

const BOTH = new Set<PayChannel>(["qris", "pay_at_counter"]);
const list = (on: PayChannel[], order: PayChannel[] = [...PAY_CHANNELS]): PayChannelSetting[] => order.map((channel) => ({ channel, enabled: on.includes(channel) }));

describe("pay channel rules (PAY-10a)", () => {
  it("accepts a full list with Bayar di kasir on, and any other channel on or off", () => {
    expect(payChannelProblem(list(["pay_at_counter"]), BOTH)).toBeNull();
    expect(payChannelProblem(list(["qris", "pay_at_counter"]), BOTH)).toBeNull();
  });

  it("refuses to switch off Bayar di kasir (CASHAC), even when another channel is on", () => {
    expect(payChannelProblem(list([]), BOTH)).toBe(CASHAC_REQUIRED_MESSAGE);
    expect(payChannelProblem(list(["qris"]), BOTH)).toBe(CASHAC_REQUIRED_MESSAGE);
  });

  it("refuses to switch on a channel that is not available", () => {
    expect(payChannelProblem(list(["card", "pay_at_counter"]), BOTH)).toBe("Kartu belum tersedia.");
    expect(payChannelProblem(list(["qris", "pay_at_counter"]), new Set<PayChannel>(["pay_at_counter"]))).toBe("QRIS belum tersedia.");
  });

  it("refuses an incomplete, repeated or unknown list", () => {
    expect(payChannelProblem(list(["pay_at_counter"]).slice(1), BOTH)).toBe("Daftar cara bayar tidak lengkap. Muat ulang halaman.");
    expect(payChannelProblem([...list(["pay_at_counter"]), { channel: "qris", enabled: true }], BOTH)).toBe("Cara bayar tidak dikenal.");
    expect(payChannelProblem([{ channel: "gopay" as PayChannel, enabled: true }], BOTH)).toBe("Cara bayar tidak dikenal.");
  });

  it("turns every available channel on for a store with nothing saved", () => {
    const merged = mergePayChannels([], BOTH);
    expect(merged.map((c) => c.channel)).toEqual([...PAY_CHANNELS]);
    expect(merged.filter((c) => c.enabled).map((c) => c.channel)).toEqual(["qris", "pay_at_counter"]);
  });

  it("keeps the saved order and puts the guest's first choice on top", () => {
    const saved = list(["qris", "pay_at_counter"], ["pay_at_counter", "qris", "virtual_account", "ewallet", "card"]).map((c, i) => ({ ...c, sortOrder: i }));
    const merged = mergePayChannels(saved, BOTH);
    expect(guestPayChannels(merged, BOTH)).toEqual(["pay_at_counter", "qris"]);
  });

  it("leaves a channel off for guests once it stops being available", () => {
    const saved = list(["qris", "pay_at_counter"]).map((c, i) => ({ ...c, sortOrder: i }));
    expect(guestPayChannels(mergePayChannels(saved, new Set<PayChannel>(["pay_at_counter"])), new Set<PayChannel>(["pay_at_counter"]))).toEqual(["pay_at_counter"]);
  });

  describe("what guests are offered (PAY-10c)", () => {
    const offers = ["gopay", "qris", "va_bca", "va_bni"].map((code) => ({ code }));
    const settings = (on: PayChannel[], order: PayChannel[]): PayChannelSetting[] => order.map((channel) => ({ channel, enabled: on.includes(channel) }));

    it("changes nothing for a store that never saved a list", () => {
      expect(applyPayChannelSettings(offers, null).map((o) => o.code)).toEqual(["gopay", "qris", "va_bca", "va_bni"]);
    });

    it("drops a channel that is off and follows the store's order", () => {
      const list = settings(["qris", "virtual_account"], ["virtual_account", "qris", "ewallet", "pay_at_counter", "card"]);
      expect(applyPayChannelSettings(offers, list).map((o) => o.code)).toEqual(["va_bca", "va_bni", "qris"]);
    });
  });

  describe("the cards guests see (CASHAC)", () => {
    const settings = (order: PayChannel[]): PayChannelSetting[] => order.map((channel) => ({ channel, enabled: true }));

    it("puts Bayar di kasir where the store's list has it", () => {
      expect(orderGuestChannels(["QRIS"], settings(["pay_at_counter", "qris", "virtual_account", "ewallet", "card"]), true)).toEqual(["CASHAC", "QRIS"]);
      expect(orderGuestChannels(["QRIS"], settings(["qris", "pay_at_counter", "virtual_account", "ewallet", "card"]), true)).toEqual(["QRIS", "CASHAC"]);
    });

    it("leaves it out while the cashier cannot take the money", () => {
      expect(orderGuestChannels(["QRIS"], settings(["pay_at_counter", "qris", "virtual_account", "ewallet", "card"]), false)).toEqual(["QRIS"]);
      expect(orderGuestChannels(["QRIS"], null, false)).toEqual(["QRIS"]);
    });

    it("puts a channel missing from a partial list last, never first", () => {
      expect(orderGuestChannels(["QRIS", "VIRTUAL_ACCOUNT"], settings(["virtual_account", "pay_at_counter"]), true)).toEqual(["VIRTUAL_ACCOUNT", "CASHAC", "QRIS"]);
    });

    it("adds it last for a store that never saved a list, so the first card stays the default", () => {
      expect(orderGuestChannels(["VIRTUAL_ACCOUNT", "QRIS"], null, true)).toEqual(["VIRTUAL_ACCOUNT", "QRIS", "CASHAC"]);
      expect(orderGuestChannels([], null, true)).toEqual(["CASHAC"]);
    });

    it("offers only Bayar di kasir when no online channel is on (R-PCH-09)", () => {
      expect(orderGuestChannels([], settings(["pay_at_counter", "qris", "virtual_account", "ewallet", "card"]), true)).toEqual(["CASHAC"]);
    });
  });
});

describe("card is not offered (owner, 14 Nov 2026)", () => {
  it("flags the card method and no other", async () => {
    const { isMethodNotOffered } = await import("@/lib/payments/pay-channels");
    expect(isMethodNotOffered("card")).toBe(true);
    for (const method of ["qris", "va_bca", "dana", "ewallet_ovo"]) expect(isMethodNotOffered(method)).toBe(false);
  });
});
