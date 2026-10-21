import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const { MESSAGE_STYLES, findStyle, promoStyleKey, automationStyleKey, styleSubject } = await import("@/server/crm/styles");
const { sentSubject, templateVariables } = await import("@/server/crm/messaging");

/*
 * #539: the approved texts of servana-design/pesan/teks-pesan.md (PM CRM, 20 Oct, 8 review changes).
 * The texts are copied, not written here; these tests hold them to the file's own writing rules.
 */

const EMOJI = /\p{Extended_Pictographic}/gu;
const REWARD_WORDS = /hadiah|kode_voucher|nilai_voucher|diskon|potongan|gratis|voucher|promo|hemat|cashback|%|\bRp/i;

describe("the approved message texts (#539)", () => {
  it("uses the approved words for each promo kind and style", () => {
    expect(findStyle(promoStyleKey("lapsed", "santai"))!.body).toBe("Halo Kak {{nama}}, udah lama nih nggak mampir ke {{cabang}}. {{hadiah}}. Ditunggu ya 👋");
    expect(findStyle(promoStyleKey("lapsed", "singkat"))!.body).toBe("Hai {{nama}}, sudah lama tidak ke {{cabang}}. {{hadiah}}. Sampai ketemu lagi ya.");
    expect(findStyle(promoStyleKey("loyal", "formal"))!.body).toBe(
      "Halo {{nama}}, terima kasih telah menjadi pelanggan setia {{cabang}}. {{hadiah}}. Sampai jumpa.",
    );
    expect(findStyle(promoStyleKey("birthday", "santai"))!.body).toBe(
      "Selamat ulang tahun, Kak {{nama}}! Salam hangat dari {{cabang}}. {{hadiah}}. Semoga harinya seru 🎉",
    );
    expect(findStyle(promoStyleKey("everyone", "formal"))!.body).toBe("Halo {{nama}}, kami dari {{cabang}} ingin berbagi kabar. {{hadiah}}. Terima kasih.");
  });

  it("uses the approved words for the automated messages", () => {
    expect(findStyle(automationStyleKey("first_order", "santai"))!.body).toBe(
      "Halo Kak {{nama}}, makasih sudah pesan di {{cabang}}. Semoga cocok, sampai ketemu lagi ya 😊",
    );
    expect(findStyle(automationStyleKey("tier_upgraded", "formal"))!.body).toBe(
      "Selamat, {{nama}}. Anda kini berada di level *{{tier}}* di {{cabang}}. Terima kasih atas kunjungan Anda.",
    );
    // Approved by the PM CRM without "lewat {{link}}" ({{link}} comes later), ending cleanly at the till.
    expect(findStyle(automationStyleKey("points_expiring", "santai"))!.body).toBe(
      "Halo Kak {{nama}}, *{{poin_hangus}} poin* Kakak di {{cabang}} hangus tanggal {{berlaku_sampai}}. Sayang kalau nggak dipakai. Tukar di kasir sebelum hangus ya.",
    );
    expect(findStyle(automationStyleKey("points_expiring", "formal"))!.body).toBe(
      "Halo {{nama}}, *{{poin_hangus}} poin* Anda di {{cabang}} akan hangus pada {{berlaku_sampai}}. Anda dapat menukarkannya di kasir sebelum tanggal tersebut.",
    );
    for (const style of ["santai", "formal"] as const) expect(findStyle(automationStyleKey("points_expiring", style))!.body).not.toMatch(/\{\{link\}\}|lewat\s*\.|melalui\s*\./);
  });

  it("keeps emoji to Santai: at most one, at the very end", () => {
    for (const style of MESSAGE_STYLES) {
      const emoji = style.body.match(EMOJI) ?? [];
      if (!style.key.endsWith(".santai")) {
        expect(emoji, style.key).toEqual([]);
        continue;
      }
      expect(emoji.length, style.key).toBeLessThanOrEqual(1);
      if (emoji.length) expect(style.body.trimEnd().endsWith(emoji[0]!), style.key).toBe(true);
    }
  });

  it("bolds only codes and numbers that matter: never the sender or the name", () => {
    for (const style of MESSAGE_STYLES) {
      for (const [, inner] of style.body.matchAll(/\*([^*]+)\*/g)) expect(inner, style.key).not.toMatch(/\{\{(nama|cabang|hadiah)\}\}/);
    }
  });

  it("gives every style an email subject from the approved list, with only known variables", () => {
    expect(styleSubject(promoStyleKey("lapsed", "santai"))).toBe("Kak {{nama}}, lama nggak ketemu");
    expect(styleSubject(promoStyleKey("lapsed", "formal"))).toBe("Kami menunggu kunjungan Anda di {{cabang}}");
    expect(styleSubject(promoStyleKey("birthday", "singkat"))).toBe("Selamat ulang tahun, {{nama}}");
    expect(styleSubject(automationStyleKey("tier_upgraded", "santai"))).toBe("Kakak naik ke level {{tier}}");
    expect(styleSubject(automationStyleKey("first_order", "formal"))).toBe("Terima kasih atas pesanan Anda");
    for (const style of MESSAGE_STYLES) {
      const subject = styleSubject(style.key);
      expect(subject, style.key).toBeTruthy();
      expect(subject!.match(EMOJI) ?? [], style.key).toEqual([]);
      for (const key of templateVariables(subject!)) expect(["nama", "cabang", "tier", "poin_hangus", "berlaku_sampai", "no_pesanan"], style.key).toContain(key);
    }
  });

  it("never names a reward in a subject: a promo can go out without one (PM CRM, #539)", () => {
    expect(styleSubject(promoStyleKey("everyone", "santai"))).toBe("Ada kabar baru dari {{cabang}}");
    expect(styleSubject(promoStyleKey("everyone", "singkat"))).toBe("Kabar baru dari {{cabang}}");
    expect(styleSubject(promoStyleKey("everyone", "formal"))).toBe("Kabar dari {{cabang}}");
    for (const style of MESSAGE_STYLES) {
      const subject = styleSubject(style.key)!;
      expect(subject, style.key).not.toMatch(REWARD_WORDS);
    }
    // The check itself catches a subject that promises something.
    for (const bad of ["Diskon 10% di {{cabang}}", "Kopi gratis dari {{cabang}}", "{{hadiah}} untuk {{nama}}", "Potongan Rp10.000"]) expect(bad).toMatch(REWARD_WORDS);
  });
});

describe("the subject an email goes out with (#555 review)", () => {
  it("turns a line break in a filled-in name into a space, so no header can be added", () => {
    const subject = sentSubject("Halo {{nama}}, kabar dari {{cabang}}", { nama: "Rani\r\nBcc: x@contoh.example", cabang: "Kemang\n" })!;
    expect(subject).not.toMatch(/[\r\n]/);
    expect(subject).toBe("Halo Rani Bcc: x@contoh.example, kabar dari Kemang");
  });

  it("leaves a clean subject as it is, and no subject as none", () => {
    expect(sentSubject("Halo {{nama}}", { nama: "Rani" })).toBe("Halo Rani");
    expect(sentSubject(null, { nama: "Rani" })).toBeNull();
  });
});
