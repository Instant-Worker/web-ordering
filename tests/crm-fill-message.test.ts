import { MESSAGE_STYLES } from "@/server/crm/styles";
import { describe, expect, it, vi } from "vitest";
import { fillMessage, VOUCHER_VARIABLES, withoutRepeatedKak, firstNameOrKak } from "@/lib/crm/fill-message";

vi.mock("server-only", () => ({}));

/*
 * #584: a promo sent without a voucher must not carry an empty {{kode_voucher}} (or its date or value);
 * the variable goes, and on a text of several lines its whole line goes.
 */

describe("filling a message", () => {
  it("fills every variable it has", () => {
    expect(fillMessage("Halo {{nama}}, kode {{kode_voucher}} sampai {{berlaku_sampai}}.", { nama: "Rina", kode_voucher: "K7PQ", berlaku_sampai: "31 Oktober 2026" })).toBe(
      "Halo Rina, kode K7PQ sampai 31 Oktober 2026.",
    );
  });

  it("drops a voucher variable that has no value, and tidies the gap it leaves (QA #584)", () => {
    expect(fillMessage("Halo Kak {{nama}},{{kode_voucher}} makasih ya.", { nama: "Rina" })).toBe("Halo Kak Rina, makasih ya.");
    expect(fillMessage("Halo {{nama}}, pakai {{kode_voucher}} ya.", { nama: "Rina" })).toBe("Halo Rina, pakai ya.");
    expect(fillMessage("Halo {{nama}} ({{kode_voucher}}).", { nama: "Rina" })).toBe("Halo Rina.");
    expect(fillMessage("{{kode_voucher}} Halo {{nama}}.", { nama: "Rina" })).toBe("Halo Rina.");
    expect(fillMessage("Halo {{nama}}, kode {{kode_voucher}}", { nama: "Rina", kode_voucher: "" })).toBe("Halo Rina, kode");
    // A link on the same line keeps its "https://".
    expect(fillMessage("Pesan di https://contoh.example/pesan {{kode_voucher}}", {})).toBe("Pesan di https://contoh.example/pesan");
  });

  it("drops the whole line of a voucher variable on a text of several lines", () => {
    const body = "Halo {{nama}}, ada kabar dari kami.\nKode: *{{kode_voucher}}*\nBerlaku sampai {{berlaku_sampai}}\nSampai ketemu.";
    expect(fillMessage(body, { nama: "Rina" })).toBe("Halo Rina, ada kabar dari kami.\nSampai ketemu.");
    expect(fillMessage(body, { nama: "Rina", kode_voucher: "K7PQ", berlaku_sampai: "31 Oktober 2026" })).toBe(
      "Halo Rina, ada kabar dari kami.\nKode: *K7PQ*\nBerlaku sampai 31 Oktober 2026\nSampai ketemu.",
    );
  });

  it("leaves other missing variables empty, as before, and never leaves {{ }}", () => {
    expect(fillMessage("Halo {{nama}}, level {{tier}}.", { nama: "Rina" })).toBe("Halo Rina, level .");
    expect(fillMessage("Halo {{ nama }}.", { nama: "Rina" })).toBe("Halo Rina.");
    expect(VOUCHER_VARIABLES).toEqual(["kode_voucher", "nilai_voucher", "berlaku_sampai"]);
  });
});

describe("the voucher's variables, for the preview and the send (#584)", async () => {
  const { voucherVariables } = await import("@/lib/crm/reward-sentence");
  const { renderTemplate } = await import("@/server/crm/messaging");
  const expiresAt = new Date("2026-10-31T10:00:00Z");
  const amount = { name: "", discountType: "amount", value: 10_000, maxDiscount: null, minSpend: 50_000 };

  it("gives a voucher's code, value and end date, and only the reward sentence without one", () => {
    expect(voucherVariables(amount, { code: "K7PQ", expiresAt })).toEqual({
      hadiah: "Gunakan kode K7PQ untuk potongan Rp10.000 (min. belanja Rp50.000), berlaku sampai 31 Oktober 2026",
      kode_voucher: "K7PQ",
      nilai_voucher: "Rp10.000",
      berlaku_sampai: "31 Oktober 2026",
    });
    expect(voucherVariables({ ...amount, discountType: "percent", value: 10 }, { code: "K7PQ", expiresAt }).nilai_voucher).toBe("10%");
    expect(voucherVariables({ ...amount, name: "Gratis Kopi Susu", discountType: "free_dish" }, { code: "K7PQ", expiresAt }).nilai_voucher).toBe("Gratis Kopi Susu");
    expect(voucherVariables(null, null)).toEqual({ hadiah: "Kunjungi kami kapan saja" });
    expect(voucherVariables(amount, { code: "K7PQ", expiresAt }, { bold: true }).hadiah).toContain("*K7PQ*");
  });

  it("sends a promo without a voucher with no empty code in it", () => {
    const body = "Halo Kak {{nama}},{{kode_voucher}} makasih sudah sering mampir ke {{cabang}}. {{hadiah}}.";
    expect(renderTemplate(body, { nama: "Rina", cabang: "Nostro", ...voucherVariables(null, null) })).toBe(
      "Halo Kak Rina, makasih sudah sering mampir ke Nostro. Kunjungi kami kapan saja.",
    );
  });

  it("is what Kirim promo and the suggestion sheet preview", async () => {
    const { readFileSync } = await import("node:fs");
    const crm = "src/app/admin/(app)/m/[merchant]/crm";
    const quick = readFileSync(`${crm}/_ui/QuickPromo.tsx`, "utf8");
    expect(quick).toContain("voucherVariables(");
    expect(quick).toContain("withoutMissingVoucher(");
    expect(quick).not.toContain("sudah disetujui WhatsApp");
    const suggestions = readFileSync(`${crm}/_lib/suggestions.ts`, "utf8");
    expect(suggestions).toContain("voucherVariables(");
  });

  it("knows a text that has no words left without a voucher (Hermes on #594)", async () => {
    const { emptyWithoutVoucher } = await import("@/lib/crm/fill-message");
    expect(emptyWithoutVoucher("{{kode_voucher}}")).toBe(true);
    expect(emptyWithoutVoucher("{{kode_voucher}}.\n\n*{{nilai_voucher}}* {{berlaku_sampai}}!")).toBe(true);
    expect(emptyWithoutVoucher("Kode {{kode_voucher}}")).toBe(false);
    expect(emptyWithoutVoucher("{{nama}} {{kode_voucher}}")).toBe(false);
    expect(emptyWithoutVoucher("{{hadiah}}")).toBe(false);
  });

  it("refuses only a text that loses its words with the voucher, never one that has no voucher variable (Hermes on #600)", async () => {
    const { emptyWithoutVoucher, usesVoucherVariable } = await import("@/lib/crm/fill-message");
    const rows: [string, boolean][] = [
      ["🎉🎉🎉", false],
      ["🎉 {{nama}}", false],
      ["!!!", false],
      ["🎉 {{kode_voucher}}", true],
      ["*{{kode_voucher}}* 🎉", true],
      ["{{ berlaku_sampai }}", true],
      ["Kode {{kode_voucher}}", false],
    ];
    for (const [body, empty] of rows) expect(emptyWithoutVoucher(body), body).toBe(empty);
    expect(usesVoucherVariable("Halo {{nama}}")).toBe(false);
    expect(usesVoucherVariable("Pakai {{ nilai_voucher }}")).toBe(true);
  });
});

// PM CRM, 29 Oct: "Kak" stands in for a guest with no name, and the styles say "Halo Kak {{nama}}".
describe("the greeting of a guest with no name", () => {
  it("does not read Kak Kak, in the sent text or in the preview", () => {
    expect(fillMessage("Halo Kak {{nama}}, ada kabar.", { nama: "Kak" })).toBe("Halo Kak, ada kabar.");
    expect(fillMessage("Halo kak {{nama}}, ada kabar.", { nama: "Kak" })).toBe("Halo kak, ada kabar.");
    expect(fillMessage("Halo Kak {{nama}}, ada kabar.", { nama: "Rani" })).toBe("Halo Kak Rani, ada kabar.");
    expect(fillMessage("Halo {{nama}}, ada kabar.", { nama: "Kak" })).toBe("Halo Kak, ada kabar.");
    expect(fillMessage("Halo Kakak Kak", {})).toBe("Halo Kakak Kak");
    const parts = [
      { text: "Halo Kak ", filled: false },
      { text: "Kak", filled: true },
      { text: ", ada kabar.", filled: false },
    ];
    expect(withoutRepeatedKak(parts)).toEqual([
      { text: "Halo Kak", filled: false },
      { text: ", ada kabar.", filled: false },
    ]);
    expect(withoutRepeatedKak([parts[0]!, { text: "Rani", filled: true }])).toEqual([parts[0], { text: "Rani", filled: true }]);
    // One rule for the sent text and the preview, also for a name that starts with Kak.
    for (const nama of ["Kak", "Kak Rani", "kak rani", "Rani", "Kakak"]) {
      const first = firstNameOrKak(nama);
      for (const name of [first, nama]) {
        const body = "Halo Kak {{nama}}, ada kabar.";
        const shown = withoutRepeatedKak([{ text: "Halo Kak ", filled: false }, { text: name, filled: true }, { text: ", ada kabar.", filled: false }]).map((p) => p.text).join("");
        expect(shown, name).toBe(fillMessage(body, { nama: name }));
      }
    }
    // Three or more in a row, in the sent text and in the preview.
    expect(fillMessage("Halo Kak Kak {{nama}}, ada kabar.", { nama: "Kak" })).toBe("Halo Kak, ada kabar.");
    expect(fillMessage("Kak kak KAK {{nama}}", { nama: "Rani" })).toBe("Kak Rani");
    const many = [{ text: "Halo Kak Kak ", filled: false }, { text: "Kak", filled: true }, { text: ", ada kabar.", filled: false }];
    expect(withoutRepeatedKak(many).map((p) => p.text).join("")).toBe(fillMessage("Halo Kak Kak {{nama}}, ada kabar.", { nama: "Kak" }));
    expect(withoutRepeatedKak([{ text: "Halo Kak ", filled: false }, { text: "Kak Kak Rani", filled: true }]).map((p) => p.text).join("")).toBe("Halo Kak Rani");
    expect(withoutRepeatedKak([parts[0]!, { text: "Kak Rani", filled: true }]).map((p) => p.text).join("")).toBe("Halo Kak Rani");
  });
});

// #692: every built-in text, subject and body, for a guest with no name, named "Kak", or named.
describe("every built-in text greets a guest with no name once (#692)", () => {
  const texts = MESSAGE_STYLES.flatMap((st) => [st.body, st.subject ?? ""]).filter((t) => t.includes("{{nama}}"));
  const vars = (nama: string) => ({ nama, cabang: "Kedai QA", hadiah: "Voucher", poin_hangus: "120", berlaku_sampai: "31 Okt", tier: "Silver", poin: "10", kode_voucher: "K7", nilai_voucher: "Rp10.000" });

  it("covers the texts that use the name", () => {
    expect(texts.length).toBeGreaterThan(15);
  });

  it("turns a missing name into Kak, once, whatever the text", () => {
    expect([firstNameOrKak(null), firstNameOrKak(undefined), firstNameOrKak(""), firstNameOrKak("   "), firstNameOrKak(" Rani Putri ")]).toEqual(["Kak", "Kak", "Kak", "Kak", "Rani"]);
    for (const name of [null, "", "  ", "Kak", "kak"]) {
      for (const t of texts) {
        const out = fillMessage(t, vars(firstNameOrKak(name)));
        expect(out, `${name}: ${t}`).not.toMatch(/\bkak\s+kak\b/i);
        expect(out, `${name}: ${t}`).not.toMatch(/\s,|\s!|,\s*,/);
        expect(out, `${name}: ${t}`).toMatch(/\bKak\b/i);
      }
    }
  });

  it("keeps an ordinary name, and a name that starts with Kak", () => {
    for (const t of texts) {
      expect(fillMessage(t, vars("Rani")), t).toContain("Rani");
      expect(fillMessage(t, vars(firstNameOrKak("Kak Rani"))), t).not.toMatch(/\bkak\s+kak\b/i);
    }
  });
});
