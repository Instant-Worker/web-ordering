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
    for (const part of ["Pesanan #A-017", "2 &times; Kopi Susu", "Rp36.000", "+ Less sugar", "Roti Bakar", "Subtotal", "Rp56.000", "-Rp6.000", "Pajak", "Rp5.000", "Total", "Rp55.000"]) {
      expect(html).toContain(part);
    }
    for (const part of ["2 x Kopi Susu  Rp36.000", "   + Less sugar", "Subtotal: Rp56.000", "Diskon: -Rp6.000", "Pajak: Rp5.000", "Total: Rp55.000", "Pesanan #A-017"]) {
      expect(text).toContain(part);
    }
  });

  it("has a clickable button and the url as text, in both parts, and says it is Indonesian", () => {
    const { html, text } = compose(detail);
    expect(html).toContain(`href="${detail.link}"`);
    expect(html).toContain(">Lihat struk</a>");
    // The url itself never shows in the HTML: a small "Buka struk" link under the button, none above it (designer review).
    expect(html).toContain(">Buka struk</a>");
    expect(html).not.toContain(`>${detail.link}<`);
    expect(html.indexOf(">Lihat struk</a>")).toBeGreaterThan(html.indexOf("Total"));
    expect(html).not.toContain("Tombol tidak tampil");
    expect(text).toContain(`Lihat struk: ${detail.link}`);
    expect(html).toContain('<html lang="id"');
    expect(html).toContain('<body lang="id"');
    expect(html).toContain('http-equiv="content-language" content="id"');
  });

  it("names the order '#A-017', a table bill 'Meja 7', and the two small lines only for what the order says", () => {
    expect(compose(detail).html).toContain("Pesanan #A-017");
    expect(compose({ ...detail, orderNo: "Meja 7, 3 kali pesan" }).html).toContain("Pesanan Meja 7, 3 kali pesan");
    expect(compose({ ...detail, orderNo: "Meja 7, 3 kali pesan" }).html).not.toContain("#Meja");
    const bare = compose(detail);
    expect(bare.html).not.toContain("Cara pesan");
    expect(bare.html).not.toContain("Bayar:");
    expect(bare.text).not.toContain("Cara pesan");
    const full = compose({ ...detail, orderMode: "Makan di tempat", payment: "QRIS" });
    for (const out of [full.html, full.text]) {
      expect(out).toContain("Cara pesan: Makan di tempat");
      expect(out).toContain("Bayar: QRIS");
    }
    expect(compose({ ...detail, payment: "QRIS" }).html).not.toContain("Cara pesan");
  });

  it("draws the designer's spacing: a line above Total, room under the last item, a negative rounding as -Rp200", () => {
    const { html } = compose({ ...detail, fees: [{ label: "Pembulatan", amount: -200 }], total: 49_800 });
    expect(html).toMatch(/border-top:1px solid #[0-9a-f]{6};[^>]*>Total</);
    expect(html).toContain("height:8px");
    expect(html).toContain("-Rp200");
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

  it("refuses a struk whose subtotal, discount, fees and total do not add up", () => {
    expect(receiptDetailError({ ...detail, total: 55_001 })).toContain("tidak cocok");
    expect(receiptDetailError({ ...detail, fees: [] })).toContain("tidak cocok");
    expect(() => compose({ ...detail, discount: 0 })).toThrow("tidak cocok");
    expect(receiptDetailError({ ...detail, fees: [{ label: "Pembulatan", amount: -200 }], total: 49_800 })).toBeNull();
  });

  it("accepts a table bill: heading rows, summed fees and a rounding line", () => {
    const bill: ReceiptDetail = {
      ...detail,
      orderNo: "Meja 7, 2 kali pesan",
      lines: [
        { name: "Pesanan 1 (A-001)", qty: 0, lineTotal: 0, depth: 0, heading: true },
        { name: "Kopi", qty: 2, lineTotal: 40_000, depth: 0 },
        { name: "Pesanan 2 (A-002)", qty: 0, lineTotal: 0, depth: 0, heading: true },
        { name: "Teh", qty: 1, lineTotal: 9_995, depth: 0 },
      ],
      subtotal: 49_995,
      discount: 0,
      fees: [{ label: "Service", amount: 5_000 }, { label: "Pembulatan", amount: 5 }],
      total: 55_000,
    };
    expect(receiptDetailError(bill)).toBeNull();
    // A bill of headings only has no item.
    expect(receiptDetailError({ ...bill, lines: bill.lines.filter((l) => l.heading) })).toBe("Struk tanpa item.");
  });

  it("falls back to the sample site for the example link when the configured address is http", () => {
    expect(sampleReceiptVars("nostro", { ORDER_BASE_URL: "http://localhost:3000" }).link).toMatch(/^https:\/\/contoh\.example\/order\/nostro\/s\//);
    expect(receiptDetailError(sampleReceiptDetail(sampleReceiptVars("nostro", { ORDER_BASE_URL: "http://localhost:3000" }), "Nostro"))).toBeNull();
    expect(sampleReceiptVars("nostro", { ORDER_BASE_URL: "https://pesan.contoh.id" }).link).toMatch(/^https:\/\/pesan\.contoh\.id\//);
  });

  it("refuses a link that is not a whole https address, since the text part prints it as written", () => {
    for (const link of ["http://pesan.contoh.id/s/1", "/order/nostro/s/1", "pesan.contoh.id/s/1", "javascript:alert(1)", "https://pesan.contoh.id/s/1 \nBcc: x@y.id"]) {
      expect(receiptDetailError({ ...detail, link })).toBe("Tautan struk harus https.");
      expect(() => compose({ ...detail, link })).toThrow("Tautan struk harus https.");
    }
    expect(receiptDetailError(detail)).toBeNull();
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
