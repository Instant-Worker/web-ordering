import { describe, expect, it } from "vitest";
import { contrast } from "@/lib/brand/palette";
import { readFileSync } from "node:fs";
import { servanaEmailLogoUrl } from "@/server/crm/email-envelope";
import { EMAIL_WIDTH, bodyWithoutReward, emailColors, escapeHtml, renderEmailHtml, safeHttpsUrl, type EmailHtmlInput } from "@/lib/crm/email-html";

const brand = {
  name: "Nostro Cafe",
  logoUrl: null,
  primary: "#b44e2b",
  primaryText: "#9a3f20",
  instagram: "nostrocafe",
  tiktok: null,
  whatsapp: "6281234567890",
  websiteUrl: null,
  mapsUrl: "https://maps.app.goo.gl/abc",
};
const sentence = "Gunakan kode BALIK10 untuk potongan Rp10.000 (min. belanja Rp50.000), berlaku sampai 31 Oktober 2026";
const promo: EmailHtmlInput = {
  brand,
  place: "Tebet",
  subject: "Kak Rani, lama nggak ketemu",
  body: `Halo Kak Rani, udah lama nih nggak mampir ke Nostro Cafe Tebet. ${sentence}. Ditunggu ya 👋`,
  reward: { sentence, code: "BALIK10", summary: "Potongan Rp10.000 · min. belanja Rp50.000 · sampai 31 Oktober 2026" },
  button: { label: "Pesan sekarang", url: "https://servana.example/order/nostro", note: "Bisa dipakai saat pesan lewat QR atau link, dan di kasir." },
  footer: {
    identity: ["Nostro Cafe", "Jl. Tebet Raya 1"],
    reason: "Anda menerima email ini karena setuju menerima promo dari Nostro Cafe lewat email.",
    unsubscribePage: "https://servana.example/admin/email/berhenti/tok123",
  },
  purpose: "marketing",
};

describe("the branded HTML email (#539, pm-1)", () => {
  it("is one 600 px table with the subject as title and nothing left in braces", () => {
    const html = renderEmailHtml(promo);
    expect(EMAIL_WIDTH).toBe(600);
    expect(html).toContain('width="600"');
    expect(html).toContain("<h1");
    expect(html).toContain("Kak Rani, lama nggak ketemu</h1>");
    // The style block has CSS braces; the content has no template braces.
    expect(html.replace(/<style>[\s\S]*?<\/style>/, "")).not.toMatch(/\{\{|\}\}/);
    expect(html).toMatch(/<meta name="color-scheme" content="light dark">/);
    expect(html).toContain("prefers-color-scheme:dark");
  });

  it("shows the reward as the code card, not in the body", () => {
    const html = renderEmailHtml(promo);
    expect(html).not.toContain(sentence);
    expect(html).toContain(">BALIK10</div>");
    expect(html).toContain("Kode voucher");
    expect(html).toContain("Halo Kak Rani, udah lama nih nggak mampir ke Nostro Cafe Tebet. Ditunggu ya 👋");
    // Without a reward the body is kept whole and no card is drawn.
    const plain = renderEmailHtml({ ...promo, reward: null, body: "Halo Kak Rani. Kunjungi kami kapan saja. Ditunggu ya 👋" });
    expect(plain).toContain("Kunjungi kami kapan saja.");
    expect(plain).not.toContain("Kode voucher");
  });

  it("puts the unsubscribe link on a promo only", () => {
    expect(renderEmailHtml(promo)).toContain('href="https://servana.example/admin/email/berhenti/tok123"');
    expect(renderEmailHtml(promo)).toContain("Berhenti terima promo");
    const account = renderEmailHtml({ ...promo, purpose: "transactional", footer: { ...promo.footer, reason: "Email ini dikirim karena Anda pelanggan Nostro Cafe." } });
    expect(account).not.toContain("Berhenti terima promo");
    expect(account).not.toContain("berhenti/tok123");
    expect(account).toContain("Dikirim lewat Servana");
  });

  it("escapes every value and links only https", () => {
    const html = renderEmailHtml({
      ...promo,
      brand: { ...brand, name: '<script>alert(1)</script>"', logoUrl: "javascript:alert(1)" },
      place: "<b>Tebet</b>",
      subject: "Halo <img src=x onerror=alert(1)>",
      body: "Halo <a href='https://jahat.example'>Kak</a> & teman.",
      reward: null,
      button: { label: "<i>Pesan</i>", url: "javascript:alert(1)" },
      footer: { identity: ["<u>Nostro</u>"], reason: "Karena <em>promo</em>.", unsubscribePage: "http://tidak-aman.example/x" },
    });
    expect(html).not.toMatch(/<script|<img src=x|<a href='https|<b>Tebet|<u>Nostro|<em>promo|<i>Pesan/);
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;&quot;");
    expect(html).toContain("&amp; teman.");
    expect(html).not.toContain("javascript:");
    expect(html).not.toContain("tidak-aman.example");
    expect(escapeHtml(`<>&"'`)).toBe("&lt;&gt;&amp;&quot;&#39;");
    expect(safeHttpsUrl("http://a.example")).toBeNull();
    expect(safeHttpsUrl("https://a.example/x")).toBe("https://a.example/x");
  });

  it("shows *bold* as bold, and keeps the brand's first letter when there is no logo", () => {
    const html = renderEmailHtml({ ...promo, reward: null, body: "Halo Kak Rani, *120 poin* Kakak hangus tanggal 31 Oktober 2026." });
    expect(html).toContain("<strong>120 poin</strong>");
    expect(html).toMatch(/aria-hidden="true">N<\/div>/);
    const withLogo = renderEmailHtml({ ...promo, brand: { ...brand, logoUrl: "https://cdn.example/logo.png" } });
    expect(withLogo).toContain('<img src="https://cdn.example/logo.png"');
    expect(withLogo).not.toMatch(/aria-hidden="true">N<\/div>/);
  });

  it("gives the button text at least 4.5:1 on any brand colour", () => {
    for (const primary of ["#b44e2b", "#2f4a7a", "#f6d74a", "#ffffff", "#000000", "#7fd3c4", "bukan warna"]) {
      const c = emailColors({ ...brand, primary, primaryText: primary });
      expect(contrast(c.onPrimary, c.primary), primary).toBeGreaterThanOrEqual(4.5);
      expect(contrast(c.primaryTextDark, "#1f1d1b"), primary).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("lists the brand's socials as text links, and none in an owner's email from Servana Studio", () => {
    const html = renderEmailHtml(promo);
    expect(html).toContain('href="https://www.instagram.com/nostrocafe/"');
    expect(html).toContain(">WhatsApp</a>");
    expect(html).toContain(">Google Maps</a>");
    expect(html).not.toContain("TikTok");
    const owner = renderEmailHtml({ ...promo, variant: "studio", purpose: "transactional", reward: null });
    expect(owner).toContain("Servana Studio");
    expect(owner).not.toContain("instagram.com");
    expect(owner).not.toContain("Nostro Cafe</td>");
  });

  it("takes the reward sentence and its full stop out of the body", () => {
    expect(bodyWithoutReward(`Halo Kak Rani. ${sentence}. Ditunggu ya 👋`, sentence)).toBe("Halo Kak Rani. Ditunggu ya 👋");
    expect(bodyWithoutReward(`Halo. ${sentence}.`, sentence)).toBe("Halo.");
    expect(bodyWithoutReward("Halo Kak Rani.", sentence)).toBe("Halo Kak Rani.");
    expect(bodyWithoutReward("Halo Kak Rani.", null)).toBe("Halo Kak Rani.");
  });

  it("breaks a long link inside the column instead of widening it on a phone (QA smoke of #555)", () => {
    const html = renderEmailHtml({ ...promo, reward: null, body: `Lihat https://www.instagram.com/${"a".repeat(80)}/ ya.` });
    expect(html).toMatch(/<p class="em-text" style="[^"]*overflow-wrap:anywhere;word-break:break-word/);
    expect(html).toMatch(/<h1 class="em-title" style="[^"]*overflow-wrap:anywhere/);
    expect(html).toMatch(/border-top:1px solid #e7e3dc;[^"]*overflow-wrap:anywhere/);
  });

  it("draws the code card's edge at 3:1 or more on its own background, even for a light brand", () => {
    for (const primary of ["#f6d74a", "#7fd3c4", "#ffffff", "#b44e2b"]) {
      const c = emailColors({ ...brand, primary, primaryText: primary });
      expect(contrast(c.primaryText, c.soft), primary).toBeGreaterThanOrEqual(3);
      expect(renderEmailHtml({ ...promo, brand: { ...brand, primary, primaryText: primary } })).toContain(`border:2px dashed ${c.primaryText}`);
    }
  });

  it("keeps the preview's links out of the Tab order, and the sent email's in it", () => {
    const preview = renderEmailHtml({ ...promo, inert: true });
    expect(preview.match(/<a /g)!.length).toBeGreaterThan(0);
    expect(preview.match(/<a /g)!.length).toBe(preview.match(/<a href="[^"]*" tabindex="-1"/g)!.length);
    expect(renderEmailHtml(promo)).not.toContain('tabindex="-1"');
  });
});

describe("the code card's summary line (#539 PR 2)", async () => {
  const { rewardSummary, voucherVariables } = await import("@/lib/crm/reward-sentence");
  const expiresAt = new Date("2026-10-31T10:00:00Z");

  it("names the value, the conditions and the last day, as the editor's sample does", () => {
    expect(rewardSummary({ name: "Balik", discountType: "amount", value: 10_000, maxDiscount: null, minSpend: 50_000 }, { code: "BALIK10", expiresAt })).toBe(
      "Potongan Rp10.000 · min. belanja Rp50.000 · sampai 31 Oktober 2026",
    );
    expect(rewardSummary({ name: "Hemat", discountType: "percent", value: 20, maxDiscount: 25_000, minSpend: 0 }, { code: "H20", expiresAt })).toBe(
      "Diskon 20% · maksimal Rp25.000 · sampai 31 Oktober 2026",
    );
    expect(rewardSummary({ name: "Gratis Kopi Susu", discountType: "free_dish", value: 0, maxDiscount: null, minSpend: 0 }, { code: "KOPI", expiresAt })).toBe(
      "Kopi Susu gratis · sampai 31 Oktober 2026",
    );
  });

  it("has nothing to say without a voucher", () => {
    expect(rewardSummary(null, null)).toBeNull();
    expect(voucherVariables(null, null)).toEqual({ hadiah: "Kunjungi kami kapan saja" });
  });

  it("shows Servana's logo from a public https address, and the words when there is none (ORD2-17b)", () => {
    const servanaLogoUrl = "https://servana.example/brand/servana-email-560.png";
    const merchant = renderEmailHtml({ ...promo, purpose: "transactional", servanaLogoUrl });
    expect(merchant).toContain('<img src="https://servana.example/brand/servana-email-280.png" width="140" height="42" alt="Servana"');
    expect(merchant).not.toContain("Dikirim lewat Servana");
    expect(renderEmailHtml({ ...promo, servanaLogoUrl: "http://servana.example/x.png" })).toContain("Dikirim lewat Servana");
    const owner = renderEmailHtml({ ...promo, variant: "studio", purpose: "transactional", reward: null, servanaLogoUrl });
    expect(owner).toContain('src="https://servana.example/brand/servana-email-560.png" width="280" height="84" alt="Servana"');
    expect(owner).toContain("Dikirim lewat Servana");
  });

  it("builds the logo address from the base the email's links use, never a hard-coded domain", () => {
    expect(servanaEmailLogoUrl({ ORDER_BASE_URL: "https://pesan.example.id/x" })).toBe("https://pesan.example.id/brand/servana-email-560.png");
    expect(servanaEmailLogoUrl({ ORDER_BASE_URL: "http://localhost:3000" })).toBeNull();
    expect(servanaEmailLogoUrl({})).toBeNull();
  });

  it.each([
    ["servana-email-560.png", 560, 168],
    ["servana-email-280.png", 280, 84],
  ])("serves %s as a %ix%i PNG with only the chunks an email needs, no C2PA", (file, width, height) => {
    const png = readFileSync(`public/brand/${file}`);
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([width, height]);
    const types: string[] = [];
    for (let at = 8; at < png.length; at += 12 + png.readUInt32BE(at)) types.push(png.toString("latin1", at + 4, at + 8));
    expect(types.every((t) => ["IHDR", "PLTE", "tRNS", "IDAT", "IEND"].includes(t))).toBe(true);
  });
});
