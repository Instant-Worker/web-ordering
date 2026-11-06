import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const { KEYWORDS, classify, duplicateWords } = await import("@/server/whatsapp/inbound/keywords");
const R = await import("@/server/whatsapp/inbound/replies");

/*
 * The text of every answer to a guest keyword (ADR-091, #745 part c) against the design's file, copied to
 * tests/fixtures/pesan. A line the design writes with " / " is a line break in the bubble. The texts that
 * name TUKAR are compared with the option on; with it off (part d not landed) they are the same text
 * without that word, which the design does not write, so those are checked by their own sentence.
 */

const design = readFileSync(path.join(process.cwd(), "tests/fixtures/pesan/teks-balasan-wa-crm.md"), "utf8");

/** The "Servana:" lines under a "**Title**" of the design, as the guest reads them. */
function said(title: string): string[] {
  const start = design.indexOf(`**${title}**`);
  if (start < 0) throw new Error(`no "${title}" in the design file`);
  const rest = design.slice(start + title.length + 4);
  const end = rest.search(/\n\*\*|\n###/);
  return [...(end < 0 ? rest : rest.slice(0, end)).matchAll(/^- (?:Servana|\(sistem\)): (.*)$/gm)].filter((m) => !m[0].startsWith("- (sistem)")).map((m) => m[1].replaceAll(" / ", "\n"));
}

const ON = { redeem: true };
const OFF = { redeem: false };
const day = (iso: string) => new Date(`${iso}T05:00:00Z`);

describe("the words a guest can send", () => {
  it("reads a keyword only when it is the whole message", () => {
    for (const text of ["POIN", "poin", "  Poin  ", "poin!", "Poin.", "POIN 🙏"]) expect(classify(text), text).toEqual({ kind: "keyword", id: "points" });
    expect(classify("stempel")).toEqual({ kind: "keyword", id: "stamps" });
    expect(classify("Voucher")).toEqual({ kind: "keyword", id: "vouchers" });
    expect(classify("bantuan")).toEqual({ kind: "keyword", id: "help" });
    for (const text of ["poin saya", "kak poin berapa", "cek poin dong", "voucher apa aja", "halo", "", "   "]) expect(classify(text), text).toEqual({ kind: "other" });
  });

  it("reads the BERHENTI family as the stop keywords and a digit pair as a choice", () => {
    for (const text of ["BERHENTI", "stop", "Stop Promo"]) expect(classify(text), text).toEqual({ kind: "keyword", id: "stop" });
    expect(classify("stop semua")).toEqual({ kind: "keyword", id: "stop_all" });
    expect(classify("2")).toEqual({ kind: "number", value: 2 });
    expect(classify(" 12. ")).toEqual({ kind: "number", value: 12 });
    expect(classify("123")).toEqual({ kind: "other" });
    expect(classify("2 kopi")).toEqual({ kind: "other" });
  });

  it("refuses a word registered twice", () => {
    expect(duplicateWords()).toEqual([]);
    const twice = [...KEYWORDS, { id: "help" as const, words: ["POIN"], exemptFromLimit: false, needsSwitch: true }];
    expect(duplicateWords(twice)).toEqual(["POIN"]);
  });

  it("exempts only the BERHENTI family from the rate and from the switch", () => {
    expect(KEYWORDS.filter((e) => e.exemptFromLimit).map((e) => e.id)).toEqual(["stop", "stop_all"]);
    // The order commands (ADR-090) have the merchant's own order switch, which the conversation reads, not CRM's.
    expect(KEYWORDS.filter((e) => !e.needsSwitch && e.handler !== "order").map((e) => e.id)).toEqual(["stop", "stop_all"]);
  });
});

describe("the answers, word for word as the design writes them", () => {
  it("POIN in points mode", () => {
    const view = { firstName: "Rani", branch: "Nostro Cafe Tebet", mode: "points" as const, points: 120, pointsValue: 24_000, vouchers: 1, card: null };
    expect(R.pointsReply(view, ON)).toBe(said("Satu merchant")[0]);
    expect(R.pointsReply(view, OFF)).toBe("Halo Kak Rani. Di *Nostro Cafe Tebet* poin Kakak *120* (senilai Rp24.000). Voucher aktif: 1.");
  });

  it("POIN in stamp mode, with the stamps that expire inside 30 days", () => {
    const card = { filled: 6, perCard: 9, rewardName: "Gratis 1 Kopi Susu Gula Aren", expiring: null };
    const view = { firstName: "Rani", branch: "Nostro Cafe Tebet", mode: "stamps" as const, points: 6, pointsValue: 0, vouchers: 0, card };
    expect(R.pointsReply(view, OFF)).toBe(said("Mode stempel")[0]);
    expect(R.pointsReply({ ...view, card: { ...card, expiring: { stamps: 2, on: day("2026-11-20") } } }, OFF)).toBe(`${said("Mode stempel")[0]} 2 stempel hangus 20 Nov.`);
    // A full card has nothing left to count down.
    expect(R.pointsReply({ ...view, card: { ...card, filled: 9 } }, OFF)).toBe("Halo Kak Rani. Di *Nostro Cafe Tebet* stempel Kakak *9 dari 9*. Voucher aktif: 0.");
  });

  it("a guest without a name is greeted without one", () => {
    const view = { firstName: null, branch: "Nostro Cafe Tebet", mode: "points" as const, points: 0, pointsValue: 0, vouchers: 0, card: null };
    expect(R.pointsReply(view, OFF).startsWith("Halo Kak. Di *Nostro Cafe Tebet*")).toBe(true);
  });

  it("the numbered list of merchants, and what follows a number", () => {
    expect(R.pickMerchantReply("Rani", ["Nostro Cafe", "Kedai Contoh", "Roti Contoh"])).toBe(said("Banyak merchant")[0]);
    expect(R.LIST_EXPIRED_REPLY).toBe(said("Pilihan hangus")[1]);
    expect(R.UNREGISTERED_REPLY).toBe(said("Belum terdaftar")[0]);
    expect(R.noListReply(ON)).toBe(said("Angka tanpa daftar")[0]);
    expect(R.noListReply(OFF)).toBe("Tidak ada daftar yang sedang dibuka. Kirim POIN untuk mulai.");
  });

  it("VOUCHER shows no code and at most five lines", () => {
    const one = [{ label: "Diskon Rp10.000", until: day("2026-11-15") }];
    expect(R.vouchersReply("Nostro Cafe Tebet", one)).toBe(said("Voucher ada")[0]);
    expect(R.vouchersReply("Nostro Cafe Tebet", [])).toBe(said("Voucher kosong")[0]);
    // Seven vouchers: the five that expire first, then how many are left (design, "7 voucher").
    const many = [30, 15, 20, 25, 1, 40, 35].map((d, n) => ({ label: `Diskon ${n + 1}%`, until: new Date(day("2026-11-01").getTime() + d * 86_400_000) }));
    const text = R.vouchersReply("Nostro Cafe Tebet", many);
    expect(text.split("\n")).toEqual([
      "Voucher aktif di Nostro Cafe Tebet:",
      "1. Diskon 5%, berlaku sampai 2 Nov",
      "2. Diskon 2%, berlaku sampai 16 Nov",
      "3. Diskon 3%, berlaku sampai 21 Nov",
      "4. Diskon 4%, berlaku sampai 26 Nov",
      "5. Diskon 1%, berlaku sampai 1 Des",
      "Dan 2 voucher lain, lihat di Poin saya.",
      "Tunjukkan nomor HP Kakak di kasir.",
    ]);
    expect(said("7 voucher")[0].endsWith("Dan 2 voucher lain, lihat di Poin saya.\nTunjukkan nomor HP Kakak di kasir.")).toBe(true);
    const three = [{ label: "Diskon Rp10.000", until: day("2026-11-15") }, { label: "Gratis 1 Kopi Susu Gula Aren", until: day("2026-11-20") }, { label: "Diskon 10%", until: day("2026-11-30") }];
    expect(R.vouchersReply("Nostro Cafe Tebet", three)).toBe(said("3 voucher")[0]);
    expect(text.length).toBeLessThan(1000);
  });

  it("STOP SEMUA names each cabang", () => {
    expect(R.stopAllReply(["Nostro Cafe Tebet", "Kedai Contoh"])).toBe(said("STOP SEMUA")[0]);
    expect(R.stopAllReply(["Nostro Cafe Tebet"])).toBe("Baik, Kakak tidak akan menerima pesan WhatsApp dari Servana untuk akun di Nostro Cafe Tebet lagi (struk, poin, promo), kecuali kode verifikasi yang Kakak minta.");
  });

  it("BANTUAN lists the words of the mode", () => {
    expect(R.helpReply("points", ON)).toBe(said("BANTUAN")[0]);
    expect(R.helpReply("stamps", ON)).toBe(said("BANTUAN stempel")[0]);
    expect(R.helpReply("points", OFF)).toBe("Kakak bisa kirim:\nPOIN: cek poin dan voucher\nVOUCHER: lihat voucher aktif\nBANTUAN: daftar ini\nBERHENTI: berhenti terima promo");
    expect(R.helpReply("stamps", OFF)).not.toContain("POIN");
    expect(R.helpReply("points", OFF)).not.toContain("STEMPEL");
  });

  it("the unknown-word notice and the unrecognised BERHENTI", () => {
    expect(R.unknownWordReply("points", ON)).toBe(said("Kata tak dikenal")[0]);
    expect(R.unknownWordReply("points", OFF)).toBe("Maaf, kami hanya mengerti POIN, VOUCHER, dan BANTUAN.");
    expect(R.unknownWordReply("stamps", OFF)).toBe("Maaf, kami hanya mengerti STEMPEL, VOUCHER, dan BANTUAN.");
    expect(R.STOP_UNRECOGNISED_REPLY).toBe(said("BERHENTI tak dikenal")[0]);
  });

  it("writes rupiah as whole numbers only", () => {
    expect(R.rupiah(0)).toBe("Rp0");
    expect(R.rupiah(1_250_000)).toBe("Rp1.250.000");
    expect(() => R.rupiah(10.5)).toThrow();
  });
});

describe("TUKAR and LANJUT texts (part d1) against the design", () => {
  const until = new Date("2026-11-04T03:58:00Z");
  it("reads TUKAR and LANJUT as keywords that need the switch", () => {
    expect(classify("tukar")).toEqual({ kind: "keyword", id: "redeem" });
    expect(classify("Lanjut")).toEqual({ kind: "keyword", id: "continue" });
    expect(KEYWORDS.filter((e) => ["redeem", "continue"].includes(e.id)).every((e) => e.needsSwitch && !e.exemptFromLimit)).toBe(true);
  });
  it("writes the lines of f2-wa-2-tukar", () => {
    const [list, confirm, code, again] = said("Tukar").map((t) => t);
    expect(list).toBe(R.rewardListReply("Nostro Cafe Tebet", 120, [{ name: "Gratis 1 Kopi Susu Gula Aren", cost: 50 }, { name: "Gratis 1 Almond Croissant", cost: 80 }]));
    expect(confirm).toBe(R.confirmRedeemReply({ name: "Gratis 1 Kopi Susu Gula Aren", cost: 50 }));
    expect(code).toBe(R.codeReply({ code: "KOPI7Q2X", reward: "Gratis 1 Kopi Susu Gula Aren", branch: "Nostro Cafe Tebet", until, points: 120, cost: 50 }));
    expect(again).toBe(R.codeStillValidReply("KOPI7Q2X", until));
  });
  it("writes the stamp and too-few-points lines", () => {
    expect(said("Mode stempel")[1]).toBe(R.stampRedeemReply("Nostro Cafe Tebet"));
    expect(said("Poin kurang")[0]).toBe(R.tooFewPointsReply({ name: "Gratis 1 Kopi Susu Gula Aren", cost: 50 }, 20));
    expect(said("Poin kurang")[1]).toBe(R.pointsChangedReply(40, 80));
  });
});

describe("YA texts (part e) against the design", () => {
  it("reads YA as a keyword that needs the switch", () => {
    expect(classify("ya")).toEqual({ kind: "keyword", id: "yes" });
    expect(classify("Ya!")).toEqual({ kind: "keyword", id: "yes" });
    expect(classify("ya kak")).toEqual({ kind: "other" });
    expect(KEYWORDS.find((e) => e.id === "yes")).toMatchObject({ needsSwitch: true, exemptFromLimit: false });
  });
  it("writes the lines of the YA scenarios", () => {
    expect(said("YA")[1]).toBe(R.consentThanksReply("Rani", "Nostro Cafe Tebet"));
    expect(said("YA dua struk")[2]).toBe(R.CONSENT_WHICH_REPLY);
    expect(said("YA dua struk")[3]).toBe(R.consentThanksReply("Rani", "Nostro Cafe Tebet"));
    expect(said("YA lewat 24 jam")[1]).toBe(R.consentExpiredReply("points", { redeem: true }));
    expect(R.consentThanksReply("Kak", "X")).toMatch(/^Terima kasih, Kak\. /);
  });
  it("writes the struk's two lines as the design does", async () => {
    const { RECEIPT_POINTS_LINE, receiptConsentLine } = await import("@/server/crm/messaging");
    const struk = said("YA")[0];
    expect(struk.endsWith(`\n${RECEIPT_POINTS_LINE}\n${receiptConsentLine("Nostro Cafe Tebet")}`)).toBe(true);
  });
});
