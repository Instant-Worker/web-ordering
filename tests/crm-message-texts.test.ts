import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const { MESSAGE_STYLES, PREVIOUS_BODIES, findStyle, promoStyleKey, automationStyleKey, styleSubject } = await import("@/server/crm/styles");
const { templateVariables } = await import("@/server/crm/messaging");

/*
 * #539: the approved texts of servana-design/pesan/teks-pesan.md (PM CRM, 20 Oct, 8 review changes).
 * The texts are copied, not written here; these tests hold them to the file's own writing rules.
 */

const EMOJI = /\p{Extended_Pictographic}/gu;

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
    // {{link}} for Poin saya comes later (#539 scope), so the till is the one place named for now.
    expect(findStyle(automationStyleKey("points_expiring", "santai"))!.body).toMatch(
      /^Halo Kak \{\{nama\}\}, \*\{\{poin_hangus\}\} poin\* Kakak di \{\{cabang\}\} hangus tanggal \{\{berlaku_sampai\}\}\./,
    );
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
      for (const key of templateVariables(subject!)) expect(["nama", "cabang", "tier", "poin_hangus", "berlaku_sampai"], style.key).toContain(key);
    }
  });

  it("remembers every text it replaced, so a row nobody edited can take the new default", () => {
    // The texts main shipped before #539, one per style.
    expect(PREVIOUS_BODIES.get(promoStyleKey("lapsed", "santai"))).toContain(
      "Halo {{nama}}, sudah lama nggak mampir ke {{cabang}}. Kami kangen! {{hadiah}}. Ditunggu ya.",
    );
    for (const style of MESSAGE_STYLES) {
      const previous = PREVIOUS_BODIES.get(style.key) ?? [];
      expect(previous, style.key).not.toContain(style.body);
    }
  });
});
