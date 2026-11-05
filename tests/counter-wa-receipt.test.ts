import { describe, expect, it } from "vitest";
import { orderPhoneReceipt, receiptField, receiptFieldStart } from "@/lib/counter/receipt";
import { REFUSAL_TEXT } from "@/server/receipts/state";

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

  // QA M1 on #610: the order kept its own number (proved by the guest, or completed), so "dicatat untuk
  // poin" would be untrue for the number typed here.
  const keptRows: { outcome: "queued" | "unavailable" | "failed" | "table_bill"; available: boolean; note: string }[] = [
    { outcome: "queued", available: true, note: "Struk masuk antrean ke 0812-3456-7890. Poin tetap di nomor pesanan." },
    { outcome: "unavailable", available: true, note: "Struk tidak bisa dikirim ke nomor ini. Poin tetap di nomor pesanan." },
    { outcome: "unavailable", available: false, note: "Struk WA belum aktif. Poin tetap di nomor pesanan." },
    { outcome: "failed", available: true, note: "Struk belum bisa dikirim, coba lagi. Poin tetap di nomor pesanan." },
    { outcome: "table_bill", available: true, note: "Pesanan di bill meja tidak dikirimi struk dari sini. Struk bill dikirim ke nomor yang diisi tamu di meja, setelah bill lunas. Poin tetap di nomor pesanan." },
  ];
  for (const r of keptRows) {
    it(`says where the points are when the order kept its number (${r.outcome}, WhatsApp ${r.available ? "on" : "off"})`, () => {
      const note = receiptField({ typed: "081234567890", available: r.available, online: true, outcome: r.outcome, numberKept: true }).note!;
      expect(note).toBe(r.note);
      expect(note).not.toContain("dicatat untuk poin");
    });
  }

  it("asks for a valid number and a connection before the tap", () => {
    expect(receiptField({ typed: "", available: true, online: true })).toMatchObject({ phone: null, invalid: false, disabled: true });
    expect(receiptField({ typed: "12", available: true, online: true })).toMatchObject({ phone: null, invalid: true, disabled: true });
    expect(receiptField({ typed: "081234567890", available: true, online: false })).toMatchObject({ disabled: true, note: "Perlu internet untuk kirim struk." });
  });

  it("says what happened, honestly: queued, already sent, or only saved", () => {
    // Queued is not delivered: never a bare "Struk dikirim" (review of #592).
    expect(receiptField({ typed: "081234567890", available: true, online: true, outcome: "queued" }).note).toBe("Struk masuk antrean ke 0812-3456-7890.");
    expect(receiptField({ typed: "081234567890", available: true, online: true, outcome: "already_sent" }).note).toBe("Struk ke nomor ini sudah diminta tadi, tidak dikirim lagi.");
    expect(receiptField({ typed: "081234567890", available: false, online: true, outcome: "unavailable" }).note).toBe("Nomor dicatat untuk poin. Struk WA belum aktif.");
    // WhatsApp is connected, but CRM will not message this guest (erased, inactive, opted out).
    expect(receiptField({ typed: "081234567890", available: true, online: true, outcome: "unavailable" }).note).toBe("Struk tidak bisa dikirim ke nomor ini. Nomor tetap dicatat untuk poin.");
    for (const outcome of ["queued", "already_sent", "unavailable", "table_bill", "failed"] as const) {
      expect(receiptField({ typed: "081234567890", available: true, online: true, outcome }).note).not.toMatch(/^Struk dikirim/);
    }
    // A server fault is not blamed on the number, and Kirim stays on for another try (review 5599799705).
    const failed = receiptField({ typed: "081234567890", available: true, online: true, outcome: "failed" });
    expect(failed.note).toBe("Struk belum bisa dikirim, coba lagi. Nomor tetap dicatat untuk poin.");
    expect(failed.note).not.toContain("nomor ini");
    expect(failed.disabled).toBe(false);
    // An order on a table's bill: the bill is named, not the number (#598, review 5599866030).
    const bill = receiptField({ typed: "081234567890", available: true, online: true, outcome: "table_bill" });
    expect(bill.note).toBe("Pesanan di bill meja tidak dikirimi struk dari sini. Struk bill dikirim ke nomor yang diisi tamu di meja, setelah bill lunas. Nomor tetap dicatat untuk poin.");
    expect(bill.disabled).toBe(true);
  });

  it("starts with the cart's number as the cashier reads it, not +62 (#595)", () => {
    expect(receiptFieldStart("+6281200059201")).toBe("0812-0005-9201");
    expect(receiptFieldStart(null)).toBe("");
    expect(receiptField({ typed: receiptFieldStart("+6281200059201"), available: true, online: true }).phone).toBe("+6281200059201");
  });

  it("turns Kirim off once that number has its answer, so a second tap cannot look like a second struk (#595)", () => {
    for (const outcome of ["queued", "already_sent", "unavailable"] as const) {
      expect(receiptField({ typed: "081234567890", available: true, online: true, outcome }).disabled, outcome).toBe(true);
    }
    // A corrected number has no answer yet: Kirim is on again.
    expect(receiptField({ typed: "081234567891", available: true, online: true }).disabled).toBe(false);
  });

  // #606: paid from Pesanan, the number already on the order, which the till has only masked.
  const masked = "+62 812-****-7860";
  const orderRows: { row: string; input: Parameters<typeof orderPhoneReceipt>[0]; expected: ReturnType<typeof orderPhoneReceipt> }[] = [
    { row: "one tap to the order's number", input: { masked, available: true, online: true }, expected: { note: null, disabled: false } },
    { row: "nothing to send without WhatsApp: the number is already on the order", input: { masked, available: false, online: true }, expected: { note: null, disabled: true } },
    { row: "offline says so", input: { masked, available: true, online: false }, expected: { note: "Perlu internet untuk kirim struk.", disabled: true } },
    { row: "queued names the masked number and turns Kirim off", input: { masked, available: true, online: true, outcome: "queued" }, expected: { note: `Struk masuk antrean ke ${masked}.`, disabled: true } },
    { row: "failed keeps Kirim on for another try", input: { masked, available: true, online: true, outcome: "failed" }, expected: { note: "Struk belum bisa dikirim, coba lagi. Nomor tetap dicatat untuk poin.", disabled: false } },
  ];
  for (const r of orderRows) {
    it(`#606 ${r.row}`, () => expect(orderPhoneReceipt(r.input)).toEqual(r.expected));
  }

  // #603: the till shows the server's message as it is, so these five sentences are the app's texts.
  it("says why a struk was refused, one sentence per reason (#603)", () => {
    expect(REFUSAL_TEXT).toEqual({
      test_order: "Pesanan uji tidak mengirim struk.",
      not_paid: "Struk dikirim setelah pesanan lunas.",
      refunded: "Pesanan ini sudah direfund penuh, struk tidak dikirim.",
      cancelled: "Pesanan ini dibatalkan, struk tidak dikirim.",
      expired: "Pesanan ini kedaluwarsa, struk tidak dikirim.",
    });
  });
});

// #603: the till shows the server's refusal reason as it is, mapped to the app's texts.
describe("the server's refusal reasons shown on the till (#603)", () => {
  const refusalCases: { reason: "test_order" | "not_paid" | "refunded" | "cancelled" | "expired"; typedNote: string; maskedNote: string }[] = [
    {
      reason: "refunded",
      typedNote: "Pesanan sudah di-refund, struk tidak dikirim.",
      maskedNote: "Pesanan sudah di-refund, struk tidak dikirim.",
    },
    {
      reason: "cancelled",
      typedNote: "Pesanan dibatalkan, struk tidak dikirim.",
      maskedNote: "Pesanan dibatalkan, struk tidak dikirim.",
    },
    {
      reason: "expired",
      typedNote: "Pesanan kedaluwarsa, struk tidak dikirim.",
      maskedNote: "Pesanan kedaluwarsa, struk tidak dikirim.",
    },
    {
      reason: "not_paid",
      typedNote: "Struk dikirim setelah pesanan lunas.",
      maskedNote: "Struk dikirim setelah pesanan lunas.",
    },
    {
      reason: "test_order",
      typedNote: "Pesanan uji tidak mengirim struk.",
      maskedNote: "Pesanan uji tidak mengirim struk.",
    },
  ];

  for (const c of refusalCases) {
    it(`shows "${c.typedNote}" when typing a number and reason=${c.reason}`, () => {
      const note = receiptField({ typed: "081234567890", available: true, online: true, reason: c.reason }).note!;
      expect(note).toBe(c.typedNote);
    });

    it(`shows "${c.maskedNote}" for the order's masked number and reason=${c.reason}`, () => {
      const masked = "+62 812-****-7860";
      const note = orderPhoneReceipt({ masked, available: true, online: true, reason: c.reason }).note!;
      expect(note).toBe(c.maskedNote);
    });
  }

  // When numberKept is true, the "dicatat untuk poin" part is replaced with "Poin tetap di nomor pesanan."
  it("replaces 'dicatat untuk poin' with kept note when numberKept=true for refunded", () => {
    const note = receiptField({ typed: "081234567890", available: true, online: true, reason: "refunded", numberKept: true }).note!;
    expect(note).toBe("Pesanan sudah di-refund, struk tidak dikirim. Poin tetap di nomor pesanan.");
    expect(note).not.toContain("dicatat untuk poin");
  });
});
