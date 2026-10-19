import { describe, expect, it } from "vitest";
import { ownerChannelName, paymentTimingLabel } from "@/lib/stores/owner-words";

describe("channels and pay modes in the owner's words (PM, 19 Okt 2026)", () => {
  it("names each QR as Studio's store page does, never by its code", () => {
    expect(ownerChannelName("dine_in", "table_qr")).toBe("QR meja");
    expect(ownerChannelName("dine_in", "counter")).toBe("QR di kasir");
    expect(ownerChannelName("takeaway", null)).toBe("QR bawa pulang");
    expect(paymentTimingLabel("pay_per_order")).toBe("Bayar tiap pesan");
    expect(paymentTimingLabel("pay_at_counter")).toBe("Bayar di kasir");
    expect(paymentTimingLabel("open_bill")).toBe("Open bill");
  });
});
