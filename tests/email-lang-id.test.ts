import { describe, expect, it } from "vitest";
import { composeEmail } from "@/server/crm/email-envelope";
import { resendPayload } from "@/server/crm/providers/resend-email";
import { MESSAGE_STYLES } from "@/server/crm/styles";
import { sampleReceiptVars } from "@/server/crm/style-test";
import { fillMessage } from "@/lib/crm/fill-message";

/* Gmail called Servana's emails "written in English". Every email says it is Indonesian in the HTML and in the header. */

const identity = { senderName: "Nostro Cafe", address: null, contact: null };

describe("the language of every email", () => {
  it.each(MESSAGE_STYLES.map((s) => [s.key, s] as const))("%s says lang id in the HTML", (_key, style) => {
    const { html } = composeEmail({ purpose: style.purpose, sample: true, subject: style.subject ?? style.label, body: style.body, identity, unsubscribe: null });
    expect(html).toContain('<html lang="id"');
    expect(html).toContain('<body lang="id"');
    expect(html).toContain('<meta http-equiv="content-language" content="id">');
  });

  it("sends Content-Language: id with every email, and keeps one that is already set", () => {
    const base = { id: "x", channel: "email" as const, to: "a@b.test", subject: "S", body: "B", purpose: "transactional" as const };
    const plain = resendPayload({ ...base, email: { fromName: null, headers: {}, html: "<p>x</p>" } }, { from: "Servana <no-reply@mail.example.id>", replyTo: null });
    expect(plain.headers).toMatchObject({ "Content-Language": "id" });
    const own = resendPayload({ ...base, email: { fromName: null, headers: { "content-language": "en" }, html: "<p>x</p>" } }, { from: "Servana <no-reply@mail.example.id>", replyTo: null });
    expect(own.headers).toEqual({ "content-language": "en" });
  });
});

describe("the struk sample", () => {
  const vars = sampleReceiptVars("nostro", { ORDER_BASE_URL: "https://pesan.servana.example.id" });
  it.each(MESSAGE_STYLES.filter((s) => s.key.startsWith("receipt.")).map((s) => [s.key, s.body] as const))("%s has no empty order number or link", (_key, body) => {
    const text = fillMessage(body, vars);
    expect(text).not.toMatch(/\(\)|\{\{/);
    expect(text).toContain("https://pesan.servana.example.id/order/nostro/s/");
  });
  it("uses the merchant's slug, not a fixed name", () => {
    expect(sampleReceiptVars("kopi-lain", {}).link).toMatch(/\/order\/kopi-lain\/s\//);
  });
});
