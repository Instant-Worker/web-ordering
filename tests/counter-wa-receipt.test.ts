import { describe, expect, it } from "vitest";
import { receiptField } from "@/lib/counter/receipt";

/*
 * "Kirim struk ke WA (no. HP)" on the Lunas screen (#402): one field for the receipt and the points,
 * at most two taps after payment. What it says before and after the tap.
 */
describe("the Lunas screen's WhatsApp receipt field", () => {
  it("takes the cart's number, so a cashier who typed it once only taps Kirim", () => {
    expect(receiptField({ typed: "0812 3456 7890", available: true, online: true })).toEqual({ phone: "+6281234567890", invalid: false, button: "Kirim", note: null, disabled: false });
  });

  it("still saves the number for points when WhatsApp is not connected, and says so", () => {
    expect(receiptField({ typed: "081234567890", available: false, online: true })).toMatchObject({ button: "Simpan no. HP", note: "Struk WA belum aktif. Nomor tetap dicatat untuk poin.", disabled: false });
  });

  it("asks for a valid number and a connection before the tap", () => {
    expect(receiptField({ typed: "", available: true, online: true })).toMatchObject({ phone: null, invalid: false, disabled: true });
    expect(receiptField({ typed: "12", available: true, online: true })).toMatchObject({ phone: null, invalid: true, disabled: true });
    expect(receiptField({ typed: "081234567890", available: true, online: false })).toMatchObject({ disabled: true, note: "Perlu internet untuk kirim struk." });
  });

  it("says what happened, honestly: queued, already sent, or only saved", () => {
    expect(receiptField({ typed: "081234567890", available: true, online: true, outcome: "queued" }).note).toBe("Struk dikirim ke 0812-3456-7890.");
    expect(receiptField({ typed: "081234567890", available: true, online: true, outcome: "already_sent" }).note).toBe("Struk sudah dikirim ke nomor ini.");
    expect(receiptField({ typed: "081234567890", available: true, online: true, outcome: "unavailable" }).note).toBe("Nomor dicatat untuk poin. Struk WA belum aktif.");
  });
});
