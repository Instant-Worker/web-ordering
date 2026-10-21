import { describe, expect, it } from "vitest";
import { buildEmail, composeEmail, emailPublicBaseUrl, footerParts, unsubscribeHeaders, fromHeader, headerSafe, parseMailbox, unsubscribeLinks } from "@/server/crm/email-envelope";

/*
 * What a CRM email carries besides its body (#535): the sender's identity and why it came, the
 * one-click unsubscribe headers on a promo (RFC 8058), and nothing a variable can turn into a header.
 */

const identity = { senderName: "Nostro Cafe", address: "Jl. Tebet Raya No. 1, Jakarta", contact: "+62 812 0000 1111" };
const links = { oneClick: "https://servana.example.id/api/crm/email/unsubscribe/v1.abc.def", page: "https://servana.example.id/admin/email/berhenti/v1.abc.def" };

describe("email envelope", () => {
  it("gives a promo the one-click headers and a footer with the identity, the reason and the link", () => {
    const email = buildEmail({ purpose: "marketing", body: "Halo Rani, ada promo.", identity, unsubscribe: links });
    expect(email.headers).toEqual({ "List-Unsubscribe": `<${links.oneClick}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" });
    expect(email.text.startsWith("Halo Rani, ada promo.\n\n-- \n")).toBe(true);
    expect(email.text).toContain("Nostro Cafe\nJl. Tebet Raya No. 1, Jakarta\n+62 812 0000 1111");
    expect(email.text).toContain("Kamu menerima email ini karena setuju menerima promo dari Nostro Cafe lewat email.");
    expect(email.text).toContain(`Berhenti terima email promo: ${links.page}`);
  });

  it("gives an account email the identity and why it came, and no unsubscribe", () => {
    const email = buildEmail({ purpose: "transactional", body: "Poinmu bertambah.", identity, unsubscribe: links });
    expect(email.headers).toEqual({});
    expect(email.text).toContain("Nostro Cafe");
    expect(email.text).toContain("Email ini dikirim karena kamu pelanggan Nostro Cafe.");
    expect(email.text).not.toContain("Berhenti");
  });

  it("gives the same footer as parts, for the HTML layout to show later", () => {
    expect(footerParts({ purpose: "marketing", identity, unsubscribe: links })).toEqual({
      identity: ["Nostro Cafe", "Jl. Tebet Raya No. 1, Jakarta", "+62 812 0000 1111"],
      reason: "Kamu menerima email ini karena setuju menerima promo dari Nostro Cafe lewat email.",
      unsubscribePage: links.page,
    });
    expect(footerParts({ purpose: "transactional", identity, unsubscribe: links }).unsubscribePage).toBeNull();
    expect(unsubscribeHeaders("transactional", null)).toEqual({});
    expect(() => unsubscribeHeaders("marketing", null)).toThrow(/berhenti langganan/);
  });

  it("refuses to build a promo without its unsubscribe link", () => {
    expect(() => buildEmail({ purpose: "marketing", body: "Promo", identity, unsubscribe: null })).toThrow(/berhenti langganan/);
  });

  it("leaves out an identity line that is empty, and flattens one that holds line breaks or control characters", () => {
    const email = buildEmail({ purpose: "transactional", body: "Isi", identity: { senderName: "Nostro\r\nBcc: x@y.z", address: null, contact: "  " }, unsubscribe: null });
    expect(email.text).toBe("Isi\n\n-- \nNostro Bcc: x@y.z\nEmail ini dikirim karena kamu pelanggan Nostro Bcc: x@y.z.");
  });

  it("builds both links from an https base and refuses anything else", () => {
    expect(unsubscribeLinks("https://servana.example.id/", "v1.abc.def")).toEqual(links);
    expect(unsubscribeLinks("http://servana.example.id", "v1.abc.def")).toBeNull();
    expect(unsubscribeLinks("https://servana.example.id", "v1.a b")).toBeNull();
  });

  it("takes the public https address from SITE_URL, else ORDER_BASE_URL", () => {
    expect(emailPublicBaseUrl({ SITE_URL: "https://a.example.id/", ORDER_BASE_URL: "https://b.example.id" })).toBe("https://a.example.id");
    expect(emailPublicBaseUrl({ ORDER_BASE_URL: "https://b.example.id" })).toBe("https://b.example.id");
    expect(emailPublicBaseUrl({ SITE_URL: "http://a.example.id" })).toBeNull();
    expect(emailPublicBaseUrl({ SITE_URL: "not a url" })).toBeNull();
    // Review of #546 (minor 3, #562): Studio's own host first, and a bad value falls through to the next.
    expect(emailPublicBaseUrl({ STUDIO_BASE_URL: "https://studio.example.id/x", SITE_URL: "https://a.example.id" })).toBe("https://studio.example.id");
    expect(emailPublicBaseUrl({ STUDIO_BASE_URL: "studio salah ketik", SITE_URL: "https://a.example.id" })).toBe("https://a.example.id");
    expect(emailPublicBaseUrl({ SITE_URL: "not a url", ORDER_BASE_URL: "https://b.example.id" })).toBe("https://b.example.id");
    expect(emailPublicBaseUrl({ SITE_URL: "http://a.example.id", ORDER_BASE_URL: "https://b.example.id" })).toBe("https://b.example.id");
    expect(emailPublicBaseUrl({})).toBeNull();
  });
});

describe("sender address", () => {
  it("reads a mailbox with or without a display name", () => {
    expect(parseMailbox("Servana <halo@mail.servana.id>")).toEqual({ name: "Servana", address: "halo@mail.servana.id", domain: "mail.servana.id" });
    expect(parseMailbox("halo@mail.servana.id")).toEqual({ name: null, address: "halo@mail.servana.id", domain: "mail.servana.id" });
    expect(parseMailbox("  HALO@Mail.Servana.ID ")).toMatchObject({ address: "halo@mail.servana.id", domain: "mail.servana.id" });
  });

  it("refuses what is not one plain address", () => {
    for (const bad of ["", "halo", "halo@", "@x.id", "a@b", "a@b.id, c@d.id", "Nama <a@b.id> <c@d.id>", "a@b.id\r\nBcc: c@d.id", "Nama <a@b.id"]) {
      expect(parseMailbox(bad)).toBeNull();
    }
  });

  it("puts the merchant's name on the configured address, quoted and without characters that could end the header", () => {
    expect(fromHeader("Nostro Cafe", "Servana <halo@mail.servana.id>")).toBe('"Nostro Cafe" <halo@mail.servana.id>');
    expect(fromHeader('Kopi "Enak" <x@evil.id>\r\nBcc: y@evil.id', "halo@mail.servana.id")).toBe('"Kopi Enak x@evil.id Bcc: y@evil.id" <halo@mail.servana.id>');
    // No name: the configured one stays.
    expect(fromHeader(null, "Servana <halo@mail.servana.id>")).toBe('"Servana" <halo@mail.servana.id>');
    expect(fromHeader("  ", "halo@mail.servana.id")).toBe("halo@mail.servana.id");
  });

  it("refuses a header value with a line break", () => {
    expect(headerSafe("Promo minggu ini")).toBe("Promo minggu ini");
    expect(() => headerSafe("Promo\r\nBcc: x@y.z")).toThrow("Subjek atau header email berisi baris baru.");
    expect(() => headerSafe("Promo\nX")).toThrow();
  });
});

describe("composeEmail (#539, QA of #594)", () => {
  const identity = { senderName: "Nostro Cafe", address: "Jl. Tebet Raya 1", contact: null };
  const links = { oneClick: "https://servana.example.id/api/crm/email/unsubscribe/tok", page: "https://servana.example.id/admin/email/berhenti/tok" };

  it("writes the text part without WhatsApp's bold stars; the HTML shows them bold (#599 S4)", () => {
    const email = composeEmail({ purpose: "marketing", subject: "Halo", body: "Pakai kode *K7PQ* di kasir ya.", identity, unsubscribe: links });
    expect(email.text.startsWith("Pakai kode K7PQ di kasir ya.\n\n-- \n")).toBe(true);
    expect(email.html).not.toContain("*K7PQ*");
    expect(email.html).toContain("K7PQ");
  });

  it("gives a test of a promo the promo's footer and button, with the unsubscribe words but no link (#599 S4)", () => {
    const email = composeEmail({ purpose: "marketing", subject: "[Tes] Halo", body: "Halo Rani.", identity, unsubscribe: null, orderUrl: "https://pesan.example.id/order/nostro", sample: true });
    expect(email.headers).toEqual({});
    expect(email.text).toContain("Kamu menerima email ini karena setuju menerima promo dari Nostro Cafe lewat email.");
    expect(email.text).toContain("Berhenti terima email promo: tautannya ada di email yang diterima pelanggan.");
    expect(email.html).toContain("Kamu menerima email ini karena setuju menerima promo dari Nostro Cafe lewat email.");
    expect(email.html).toContain('href="https://pesan.example.id/order/nostro"');
    expect(email.html).toContain("Berhenti terima promo");
    expect(email.html).not.toMatch(/<a [^>]*>Berhenti terima promo/);
  });

  it("still refuses a real promo without its unsubscribe links", () => {
    expect(() => composeEmail({ purpose: "marketing", subject: "Halo", body: "Halo.", identity, unsubscribe: null })).toThrow(/berhenti langganan/);
  });
});
