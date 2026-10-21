import { describe, expect, it } from "vitest";
import { TEMPLATE_VARIABLES, renderTemplate, validateTemplate } from "@/server/crm/messaging";
import { MESSAGE_STYLES, findStyle, receiptStyleKey } from "@/server/crm/styles";
import { STYLE_VARIABLES, styleTextError } from "@/lib/crm/style-text";
import {
  RECEIPT_TOKEN_LENGTH,
  counterReceiptLink,
  newReceiptToken,
  receiptBaseUrl,
  statusPageLink,
  whatsAppReceiptsAvailable,
} from "@/server/receipts/links";

/*
 * WhatsApp receipts (#402, servana-design/pesan/teks-pesan.md section 3, approved in
 * servana-crm/review-teks-pesan-v58.md c): the texts, the variables they use and the links they carry.
 */

describe("receipt texts", () => {
  it("are the two approved styles, word for word, and transactional", () => {
    expect(findStyle(receiptStyleKey("santai"))).toMatchObject({
      purpose: "transactional",
      body: "Makasih sudah mampir ke {{cabang}}! Struk pesanan {{no_pesanan}} ({{total}}) bisa dilihat di {{link}} ya.",
    });
    expect(findStyle(receiptStyleKey("formal"))).toMatchObject({
      purpose: "transactional",
      body: "Terima kasih atas pesanan Anda di {{cabang}}. Struk pesanan {{no_pesanan}} sebesar {{total}} dapat dilihat di {{link}}. Terima kasih.",
    });
    // A style key the template table accepts (0079: three dot-separated parts).
    for (const style of MESSAGE_STYLES) expect(style.key).toMatch(/^[a-z_]{1,20}\.[a-z_]{1,30}\.[a-z_]{1,20}$/);
  });

  it("use no name, no promo and only known variables", () => {
    for (const key of [receiptStyleKey("santai"), receiptStyleKey("formal")]) {
      const style = findStyle(key)!;
      // The cashier often types only the number (teks-pesan.md: no {{nama}}).
      expect(style.body).not.toContain("{{nama}}");
      expect(style.body).not.toContain("{{hadiah}}");
      // No points balance in a receipt, in either text (PM ordering, #592).
      expect(`${style.subject ?? ""} ${style.body}`).not.toMatch(/poin|point|saldo/i);
      expect(() => validateTemplate({ name: style.label, channel: "whatsapp", purpose: style.purpose, subject: null, body: style.body })).not.toThrow();
    }
  });

  it("fill the order number, the total and the link", () => {
    expect(TEMPLATE_VARIABLES.map((v) => v.key)).toEqual(expect.arrayContaining(["link", "no_pesanan", "total"]));
    const body = renderTemplate(findStyle(receiptStyleKey("santai"))!.body, {
      cabang: "Nostro Cafe",
      no_pesanan: "A-012",
      total: "Rp40.000",
      link: "https://order.example.com/order/nostro-cafe/status/abc",
    });
    expect(body).toBe("Makasih sudah mampir ke Nostro Cafe! Struk pesanan A-012 (Rp40.000) bisa dilihat di https://order.example.com/order/nostro-cafe/status/abc ya.");
  });
});

describe("receipt links", () => {
  it("use ORDER_BASE_URL only, never a guessed address", () => {
    expect(receiptBaseUrl({ ORDER_BASE_URL: "https://order.example.com/" })).toBe("https://order.example.com");
    expect(receiptBaseUrl({ ORDER_BASE_URL: "http://localhost:3000" })).toBe("http://localhost:3000");
    expect(receiptBaseUrl({})).toBeNull();
    expect(receiptBaseUrl({ ORDER_BASE_URL: "  " })).toBeNull();
    expect(receiptBaseUrl({ ORDER_BASE_URL: "ftp://order.example.com" })).toBeNull();
    expect(receiptBaseUrl({ ORDER_BASE_URL: "not a url" })).toBeNull();
  });

  it("point a web order at its status page and a Counter order at its token page", () => {
    const base = "https://order.example.com";
    expect(statusPageLink(base, "nostro-cafe", "0b9c2f8e-0000-4000-8000-000000000001")).toBe(
      "https://order.example.com/order/nostro-cafe/status/0b9c2f8e-0000-4000-8000-000000000001",
    );
    expect(counterReceiptLink(base, "nostro-cafe", "AbC_dEf-123")).toBe("https://order.example.com/order/nostro-cafe/struk/AbC_dEf-123");
  });

  it("make long random URL-safe tokens, not order numbers", () => {
    const tokens = new Set(Array.from({ length: 200 }, () => newReceiptToken()));
    expect(tokens.size).toBe(200);
    for (const token of tokens) expect(token).toMatch(new RegExp(`^[A-Za-z0-9_-]{${RECEIPT_TOKEN_LENGTH}}$`));
    expect(RECEIPT_TOKEN_LENGTH).toBeGreaterThanOrEqual(32);
  });

  it("are available only with a WhatsApp sender and a public address", () => {
    const live = { CRM_WHATSAPP_PROVIDER: "openwa", OPENWA_BASE_URL: "https://wa.example.com", OPENWA_API_KEY: "k", OPENWA_SESSION_ID: "s", ORDER_BASE_URL: "https://order.example.com" };
    expect(whatsAppReceiptsAvailable({ ...live, NODE_ENV: "production" })).toBe(true);
    expect(whatsAppReceiptsAvailable({ ORDER_BASE_URL: "https://order.example.com", NODE_ENV: "production" })).toBe(false);
    expect(whatsAppReceiptsAvailable({ ...live, ORDER_BASE_URL: "", NODE_ENV: "production" })).toBe(false);
    // Development's fake sender counts, so the flow can be tried end to end.
    expect(whatsAppReceiptsAvailable({ ORDER_BASE_URL: "http://localhost:3000", NODE_ENV: "development" })).toBe(true);
    expect(whatsAppReceiptsAvailable({ ORDER_BASE_URL: "http://localhost:3000", NODE_ENV: "development", CRM_MESSAGE_SENDER: "off" })).toBe(false);
  });
});

describe("the owner's struk text: no promo, no link (PM ordering on #592, P-3)", () => {
  const RECEIPT = STYLE_VARIABLES.receipt;
  const REFUSED = "Struk tidak boleh berisi promo atau link.";
  const ok = "Makasih sudah mampir ke {{cabang}}! Struk pesanan {{no_pesanan}} ({{total}}) bisa dilihat di {{link}} ya.";

  it("refuses a voucher variable or a link on save, on WhatsApp and in an email subject", () => {
    for (const extra of [
      "Pakai kode {{kode_voucher}} ya.",
      "Diskon {{nilai_voucher}} buat kamu.",
      "Berlaku sampai {{berlaku_sampai}}.",
      "Dapat {{hadiah}} nih.",
      "Kode {{voucher_baru}} juga.",
      "Pesan lagi di https://contoh.id ya.",
      "Lihat http://contoh.id ya.",
      "Mampir ke www.contoh.id ya.",
      "Chat kami di wa.me/6281234567890 ya.",
      "Chat kami di WA.ME/6281234567890 ya.",
    ]) {
      expect(styleTextError({ channel: "whatsapp", subject: null, body: `${ok} ${extra}` }, RECEIPT), extra).toBe(REFUSED);
      expect(styleTextError({ channel: "email", subject: `Struk ${extra}`, body: ok }, RECEIPT), extra).toBe(REFUSED);
    }
  });

  it("accepts the default texts, a text with its own chips, and leaves promo texts free to carry both", () => {
    for (const key of [receiptStyleKey("santai"), receiptStyleKey("formal")]) {
      const style = findStyle(key)!;
      expect(styleTextError({ channel: "whatsapp", subject: null, body: style.body }, RECEIPT)).toBeNull();
      expect(styleTextError({ channel: "email", subject: style.subject, body: style.body }, RECEIPT)).toBeNull();
    }
    expect(styleTextError({ channel: "whatsapp", subject: null, body: `${ok} Sampai jumpa lagi.` }, RECEIPT)).toBeNull();
    // Words that only look like the rule's: "www" without a dot, "wa me", "http" without "://".
    expect(styleTextError({ channel: "whatsapp", subject: null, body: `${ok} Kopi www enak, wa me senang, http itu protokol.` }, RECEIPT)).toBeNull();
    // A promo may carry a voucher and a link: the rule is the struk's alone.
    expect(styleTextError({ channel: "whatsapp", subject: null, body: "Kak {{nama}}, pakai {{kode_voucher}} di https://contoh.id ya." }, STYLE_VARIABLES.promo)).toBeNull();
  });
});
