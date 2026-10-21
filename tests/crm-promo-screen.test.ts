import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { rewardSentence } from "@/lib/crm/reward-sentence";
import { parseQuickPromoForm, type QuickPromoForm } from "@/server/crm/promo-form";
import { PROMO_GROUPS } from "@/server/crm/promo-groups";
import { rewardName } from "@/server/crm/quick-promo";
import { parseSegmentRules } from "@/server/crm/segments";

vi.mock("server-only", () => ({}));

const NOW = new Date("2026-10-19T03:00:00Z");
const form = (over: Partial<QuickPromoForm> = {}): QuickPromoForm => ({
  group: "lapsed",
  reward: { kind: "amount", amount: 10_000 },
  minSpend: 30_000,
  validDays: 14,
  style: "santai",
  measure: true,
  sendAt: null,
  creationKey: "promo-0000000001",
  holdoutSeed: "0f8e0c1a-1111-4222-8333-444455556666",
  ...over,
});

describe("one-screen promo input (#400 unit 5)", () => {
  it("reads a complete form into the promo's parts", () => {
    const input = parseQuickPromoForm(form(), true, NOW);
    expect(input).toMatchObject({ style: "santai", reward: { kind: "amount", amount: 10_000, minSpend: 30_000 }, holdoutPercent: 10, sendAt: null });
    expect(input.group.key).toBe("lapsed");
    expect(parseQuickPromoForm(form({ measure: false }), true, NOW).holdoutPercent).toBe(0);
  });

  it("gives staff without voucher rights only Tanpa (decision 5)", () => {
    expect(() => parseQuickPromoForm(form(), false, NOW)).toThrow(/izin voucher/);
    expect(parseQuickPromoForm(form({ reward: { kind: "none" } }), false, NOW).reward).toEqual({ kind: "none" });
  });

  it("refuses an unknown group, style, reward, seed or a schedule out of range", () => {
    expect(() => parseQuickPromoForm(form({ group: "vip" }), true, NOW)).toThrow(/kepada siapa/);
    expect(() => parseQuickPromoForm(form({ style: "puitis" }), true, NOW)).toThrow(/gaya/);
    expect(() => parseQuickPromoForm(form({ reward: { kind: "cashback" } as never }), true, NOW)).toThrow(/hadiah/);
    expect(() => parseQuickPromoForm(form({ holdoutSeed: "x" }), true, NOW)).toThrow(/Muat ulang/);
    expect(() => parseQuickPromoForm(form({ sendAt: "2026-10-18T03:00:00Z" }), true, NOW)).toThrow(/Jadwal/);
    expect(() => parseQuickPromoForm(form({ sendAt: "2027-01-01T03:00:00Z" }), true, NOW)).toThrow(/Jadwal/);
    expect(parseQuickPromoForm(form({ sendAt: "2026-10-20T03:00:00Z" }), true, NOW).sendAt).toEqual(new Date("2026-10-20T03:00:00Z"));
  });

  it("has four groups whose rules are valid segment rules, birthdays in this Jakarta month", () => {
    expect(PROMO_GROUPS.map((g) => g.key)).toEqual(["lapsed", "loyal", "birthday", "everyone"]);
    for (const group of PROMO_GROUPS) expect(parseSegmentRules(group.rules(NOW))).toEqual(group.rules(NOW));
    // "Bulan ini" is the month the promo goes out, resolved when it is counted and sent, never a
    // month number frozen when it was made (review 5588763881).
    expect(PROMO_GROUPS[2].rules(new Date("2026-10-31T18:00:00Z"))).toEqual({ birthdayThisMonth: true });
    expect(PROMO_GROUPS[2].rules(new Date("2026-03-02T04:00:00Z"))).toEqual(PROMO_GROUPS[2].rules(new Date("2026-04-11T04:00:00Z")));
  });

  it("keeps no group rule that names a date or a month (review 5588763881)", () => {
    for (const group of PROMO_GROUPS) {
      const rules = group.rules(NOW);
      expect(rules.birthdayMonth, group.key).toBeUndefined();
    }
  });

  it("stores the birthday-this-month marker only as true (the reverse case)", () => {
    expect(parseSegmentRules({ birthdayThisMonth: true })).toEqual({ birthdayThisMonth: true });
    expect(parseSegmentRules({ birthdayThisMonth: "yes" })).toEqual({});
    expect(parseSegmentRules({ birthdayThisMonth: false })).toEqual({});
  });
});

describe("the one-off voucher's name and sentence", () => {
  it("is named after the reward, never the promo's internal name", () => {
    expect(rewardName({ kind: "amount", amount: 10_000, minSpend: 0 }, null)).toBe("Potongan Rp10.000");
    expect(rewardName({ kind: "percent", percent: 10, maxDiscount: null, minSpend: 0 }, null)).toBe("Diskon 10%");
    expect(rewardName({ kind: "free_dish", dishId: "d", minSpend: 0 }, "Kopi Susu")).toBe("Gratis Kopi Susu");
  });

  it("reads a free item as \"Kopi Susu gratis\" in {{hadiah}} (#539)", () => {
    const expiresAt = new Date("2026-11-02T10:00:00Z");
    const free = { name: "Gratis Kopi Susu", discountType: "free_dish", value: 0, maxDiscount: null, minSpend: 30_000 };
    expect(rewardSentence(free, { code: "K7PQ", expiresAt })).toBe("Gunakan kode K7PQ untuk Kopi Susu gratis (min. belanja Rp30.000), berlaku sampai 2 November 2026");
    expect(rewardSentence({ ...free, name: "Kopi Susu" }, { code: "K7PQ", expiresAt })).toMatch(/untuk Kopi Susu gratis/);
  });
});

describe("Kirim lagi (#587 item 6)", () => {
  it("is a link to the promo screen: the count shows there before anything is sent", () => {
    const source = readFileSync("src/app/admin/(app)/m/[merchant]/crm/_ui/SendAgain.tsx", "utf8");
    expect(source).toMatch(/<Link href=\{promoAgainHref\(/);
    expect(source).not.toContain("toast.sending(");
  });
});

describe("the promo screen before Kirim (#587 item 8, QA uji-574-576-581 576-1)", () => {
  const ui = readFileSync("src/app/admin/(app)/m/[merchant]/crm/_ui/QuickPromo.tsx", "utf8");

  it("greets nobody when the group has nobody to send to", () => {
    expect(ui).toMatch(/audience === 0 && !sendAt \? \(\s*<p className="crm-sheet-bubble crm-sheet-bubble-empty">Belum ada penerima\.<\/p>/);
    // The name in the preview comes from the picked group, not from any customer of the merchant.
    expect(ui).toContain("nama: group.sampleName ?? screen.sample.nama");
    expect(readFileSync("src/app/admin/(app)/m/[merchant]/crm/_lib/promo.ts", "utf8")).toContain("sampleName: await previewName(crm, merchantId, rules, now)");
  });

  it("keeps the chips off the card's edge: the card padding beats `.admin fieldset`", () => {
    const css = readFileSync("src/app/admin/(app)/m/[merchant]/crm/crm.css", "utf8");
    expect(css).toMatch(/\.admin fieldset\.crm-promo-step \{\s*padding: 12px 14px;/);
    expect(readFileSync("src/app/admin/studio.css", "utf8")).toMatch(/\.admin fieldset \{\s*margin: 0;\s*padding: 0;/);
  });

  it("says the send hours, today's limit and the 24-hour rule before sending", async () => {
    const { promoSendWindowNote } = await import("@/app/admin/(app)/m/[merchant]/crm/_lib/promo-send-block");
    expect(promoSendWindowNote({ from: "09.00", to: "20.00", limitToday: 100 })).toBe(
      "Promo keluar pukul 09.00–20.00, paling banyak 100 pesan promo per hari dari nomor WhatsApp ini. Promo berhenti dikirim kalau WhatsApp terputus lebih dari 24 jam.",
    );
    expect(ui).toContain("{screen.sendWindow && <p className=\"admin-muted crm-sheet-note\">{promoSendWindowNote(screen.sendWindow)}</p>}");
  });
});

describe("a promo spread over days by the daily limit (#593, PM CRM)", () => {
  // Warm-up 30/100/200: a new number has 30 today, 30 for the rest of week one, then 100.
  const days = (slots: number[]) => slots.map((n, k) => ({ slots: n, endsAt: new Date(Date.UTC(2026, 9, 21 + k, 13)).toISOString() }));
  const week = days([30, 30, 30, 30, 30, 30, 30, 100, 100]);

  it("counts the days from the warm-up limits, behind promos already waiting", async () => {
    const { promoSendDays } = await import("@/app/admin/(app)/m/[merchant]/crm/_lib/promo-send-block");
    expect(promoSendDays(30, 0, week)).toEqual({ first: 0, last: 0, days: 1 });
    expect(promoSendDays(31, 0, week)).toEqual({ first: 0, last: 1, days: 2 });
    expect(promoSendDays(250, 0, week)).toEqual({ first: 0, last: 7, days: 8 });
    // 20 already waiting take today's first 20 slots.
    expect(promoSendDays(15, 20, week)).toEqual({ first: 0, last: 1, days: 2 });
    // Today's hours are over: it starts tomorrow, and that is one day.
    expect(promoSendDays(10, 0, days([0, 30]))).toEqual({ first: 1, last: 1, days: 1 });
    expect(promoSendDays(1000, 0, week)).toBeNull();
    expect(promoSendDays(0, 0, week)).toBeNull();
  });

  it("says nothing for a send that fits today, and says how many days for one that does not", async () => {
    const { promoSpreadNotes } = await import("@/app/admin/(app)/m/[merchant]/crm/_lib/promo-send-block");
    expect(promoSpreadNotes({ recipients: 30, backlog: 0, capacity: week, voucherExpiresAt: null })).toEqual([]);
    expect(promoSpreadNotes({ recipients: 120, backlog: 0, capacity: week, voucherExpiresAt: null })).toEqual(["Dikirim bertahap selama 4 hari karena batas harian WhatsApp."]);
    // Today is full and everything goes tomorrow: one day, not spread (#593 review, minor 2).
    expect(promoSpreadNotes({ recipients: 10, backlog: 0, capacity: days([0, 30, 30]), voucherExpiresAt: null })).toEqual([]);
    // Behind a backlog that fills today, 10 people still go in one day.
    expect(promoSpreadNotes({ recipients: 10, backlog: 30, capacity: week, voucherExpiresAt: null })).toEqual([]);
    expect(promoSpreadNotes({ recipients: 0, backlog: 0, capacity: week, voucherExpiresAt: null })).toEqual([]);
  });

  it("warns, in what the system does, when the voucher expires before the last day's sending ends", async () => {
    const { promoSpreadNotes } = await import("@/app/admin/(app)/m/[merchant]/crm/_lib/promo-send-block");
    const warning = "Sebagian tamu tidak akan menerima promo karena voucher habis sebelum giliran mereka. Perpanjang masa berlaku atau kecilkan kelompok.";
    // 120 people take 4 days (ends 24 Oct 20.00 WIB); a 2-day voucher ends 23 Oct.
    expect(promoSpreadNotes({ recipients: 120, backlog: 0, capacity: week, voucherExpiresAt: new Date(Date.UTC(2026, 9, 23, 5)) })).toEqual([
      "Dikirim bertahap selama 4 hari karena batas harian WhatsApp.",
      warning,
    ]);
    // A 14-day voucher outlasts the spread (reverse case).
    expect(promoSpreadNotes({ recipients: 120, backlog: 0, capacity: week, voucherExpiresAt: new Date(Date.UTC(2026, 10, 4)) })).not.toContain(warning);
  });

  it("shows the notes for a send now, without blocking Kirim", () => {
    const ui = readFileSync("src/app/admin/(app)/m/[merchant]/crm/_ui/QuickPromo.tsx", "utf8");
    expect(ui).toMatch(/screen\.sendWindow &&\s*!sendAt &&\s*promoSpreadNotes\(/);
    expect(ui).toContain("voucherExpiresAt: program ? expires : null");
    const block = readFileSync("src/app/admin/(app)/m/[merchant]/crm/_lib/promo-send-block.ts", "utf8");
    expect(block.slice(block.indexOf("export function promoSendBlock"), block.indexOf("const count"))).not.toContain("bertahap");
  });
});
