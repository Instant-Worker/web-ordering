import { describe, expect, it } from "vitest";
import { composeEmail } from "@/server/crm/email-envelope";
import { sampleReceiptDetail, sampleReceiptVars } from "@/server/crm/style-test";
import { findStyle } from "@/server/crm/styles";
import { fillMessage } from "@/lib/crm/fill-message";
import { receiptDetailError, type ReceiptDetail } from "@/lib/crm/receipt-detail";

const identity = { senderName: "Nostro Cafe", address: null, contact: null };
const detail: ReceiptDetail = {
  orderNo: "A-017",
  branch: "Nostro Cafe Tebet",
  lines: [
    { name: "Kopi Susu", qty: 2, lineTotal: 36_000, depth: 0 },
    { name: "Less sugar", qty: 1, lineTotal: 0, depth: 1 },
    { name: "Roti Bakar", qty: 1, lineTotal: 20_000, depth: 0 },
  ],
  subtotal: 56_000,
  discount: 6_000,
  fees: [{ label: "Pajak", amount: 5_000 }],
  total: 55_000,
  link: "https://pesan.contoh.id/order/nostro/s/ABC123",
};
const compose = (receipt: ReceiptDetail, body = "Struk pesanan A-017 (Rp55.000) bisa dilihat di tautan di bawah.") =>
  composeEmail({ purpose: "transactional", subject: "Struk pesanan A-017 di Nostro Cafe", body, identity, unsubscribe: null, receipt });

describe("the struk email carries the order's detail and a link", () => {
  it("lists items, quantity, prices, subtotal, discount, fees, total, number and cabang, in HTML and in text", () => {
    const { html, text } = compose(detail);
    for (const part of ["A-017", "Nostro Cafe Tebet", "2 &times; Kopi Susu", "Rp36.000", "+ Less sugar", "Roti Bakar", "Subtotal", "Rp56.000", "-Rp6.000", "Pajak", "Rp5.000", "Total", "Rp55.000"]) {
      expect(html).toContain(part);
    }
    for (const part of ["2 x Kopi Susu  Rp36.000", "   + Less sugar", "Subtotal: Rp56.000", "Diskon: -Rp6.000", "Pajak: Rp5.000", "Total: Rp55.000", "Pesanan A-017 - Nostro Cafe Tebet"]) {
      expect(text).toContain(part);
    }
  });

  it("has a clickable button and the url as text, in both parts, and says it is Indonesian", () => {
    const { html, text } = compose(detail);
    expect(html).toContain(`href="${detail.link}"`);
    expect(html).toContain(">Lihat struk</a>");
    expect(html).toContain(`>${detail.link}</a>`);
    expect(text).toContain(`Lihat struk: ${detail.link}`);
    expect(html).toContain('<html lang="id"');
    expect(html).toContain('<body lang="id"');
    expect(html).toContain('http-equiv="content-language" content="id"');
  });

  it("leaves out the discount row when there is none", () => {
    const { html, text } = compose({ ...detail, discount: 0, fees: [], total: 56_000 });
    expect(html).not.toContain("Diskon");
    expect(text).not.toContain("Diskon");
  });

  it("refuses a struk with no number, total, link or items, and amounts that are not whole rupiah", () => {
    for (const bad of [{ orderNo: " " }, { link: "" }, { total: Number.NaN }, { lines: [] }, { discount: 0.5 }]) {
      expect(receiptDetailError({ ...detail, ...bad })).not.toBeNull();
      expect(() => compose({ ...detail, ...bad })).toThrow();
    }
  });

  it("fills the default struk texts from the sample variables with no hole in them", () => {
    const vars = sampleReceiptVars("nostro", { ORDER_BASE_URL: "https://pesan.contoh.id" });
    for (const key of ["receipt.order.santai", "receipt.order.formal"]) {
      const text = fillMessage(findStyle(key)!.body, { ...vars, cabang: "Nostro Cafe" });
      expect(text).not.toMatch(/\{\{|\(\)|sebesar\s+dapat|di\s*\.|di\s+ya/);
      expect(text).toContain("A-012");
      expect(text).toContain("Rp40.000");
      expect(text).toContain("https://pesan.contoh.id/order/nostro/s/");
    }
    const sample = sampleReceiptDetail(vars, "Nostro Cafe");
    expect(receiptDetailError(sample)).toBeNull();
    expect(sample.lines.reduce((sum, l) => sum + l.lineTotal, 0)).toBe(sample.subtotal);
    expect(sample.total).toBe(40_000);
  });
});
