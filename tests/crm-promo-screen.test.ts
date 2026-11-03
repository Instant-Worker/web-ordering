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
    expect(ui).toMatch(/audience === 0 && counts.tests === 0 && !sendAt \? \(\s*<p className="crm-sheet-bubble crm-sheet-bubble-empty">Belum ada penerima\.<\/p>/);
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
    expect(ui).toContain("screen.sendWindow && <p className=\"admin-muted crm-sheet-note\">{promoSendWindowNote(screen.sendWindow)}</p>");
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

  // "Now" is 21 Oct 10.00 WIB; a promo without a voucher stops 7 days after it is queued.
  const now = Date.UTC(2026, 9, 21, 3);
  const noVoucherEnds = new Date(now + 7 * 86_400_000);
  const long = days([...Array(7).fill(30), ...Array(85).fill(100)]);
  const spread = (n: number) => `Dikirim bertahap selama ${n} hari karena batas harian WhatsApp.`;

  // Every case of the note, capped at the promo's own life (#593 review 5600790556).
  it.each([
    { name: "fits today, no voucher", recipients: 30, backlog: 0, capacity: week, endsAt: noVoucherEnds, voucher: false, want: [] as string[] },
    { name: "4 days, no voucher", recipients: 120, backlog: 0, capacity: week, endsAt: noVoucherEnds, voucher: false, want: [spread(4)] },
    { name: "today full, all tomorrow: one day, not spread", recipients: 10, backlog: 0, capacity: days([0, 30, 30]), endsAt: noVoucherEnds, voucher: false, want: [] },
    { name: "behind a backlog that fills today, still one day", recipients: 10, backlog: 30, capacity: week, endsAt: noVoucherEnds, voucher: false, want: [] },
    { name: "nobody", recipients: 0, backlog: 0, capacity: week, endsAt: noVoucherEnds, voucher: false, want: [] },
    { name: "2-day voucher, 4 days needed: says the 2 days it has, then the warning", recipients: 120, backlog: 0, capacity: week, endsAt: new Date(Date.UTC(2026, 9, 23, 5)), voucher: true, want: [spread(2), "VOUCHER"] },
    { name: "14-day voucher outlasts the spread", recipients: 120, backlog: 0, capacity: week, endsAt: new Date(Date.UTC(2026, 10, 4)), voucher: true, want: [spread(4)] },
    { name: "7-day voucher, 1000 people: 7 days, never 'lebih dari 60 hari'", recipients: 1000, backlog: 0, capacity: long, endsAt: new Date(now + 7 * 86_400_000), voucher: true, want: [spread(7), "VOUCHER"] },
    { name: "no voucher, 1000 people: 7 days and the no-voucher warning", recipients: 1000, backlog: 0, capacity: long, endsAt: noVoucherEnds, voucher: false, want: [spread(7), "NO_VOUCHER"] },
    // Nobody reached at all: no "Sebagian" note; Kirim is off instead (`promoNoneBeforeEnd`, QA on #604).
    { name: "voucher ends before today's sending ends: no note, Kirim off", recipients: 10, backlog: 0, capacity: week, endsAt: new Date(Date.UTC(2026, 9, 21, 5)), voucher: true, want: [] },
    { name: "backlog fills the voucher's whole life: no note, Kirim off", recipients: 10, backlog: 500, capacity: week, endsAt: new Date(Date.UTC(2026, 9, 23, 5)), voucher: true, want: [] },
    { name: "backlog fills the 7 days of a promo without voucher: no note, Kirim off", recipients: 10, backlog: 5000, capacity: long, endsAt: noVoucherEnds, voucher: false, want: [] },
    { name: "90-day voucher, 3000 people: fits in 35 days", recipients: 3000, backlog: 0, capacity: long, endsAt: new Date(now + 90 * 86_400_000), voucher: true, want: [spread(35)] },
  ])("$name", async ({ recipients, backlog, capacity, endsAt, voucher, want }) => {
    const { promoSpreadNotes, SPREAD_VOUCHER_WARNING, SPREAD_NO_VOUCHER_WARNING } = await import("@/app/admin/(app)/m/[merchant]/crm/_lib/promo-send-block");
    const notes = promoSpreadNotes({ recipients, backlog, capacity, promoEndsAt: endsAt, voucher });
    expect(notes).toEqual(want.map((w) => (w === "VOUCHER" ? SPREAD_VOUCHER_WARNING : w === "NO_VOUCHER" ? SPREAD_NO_VOUCHER_WARNING : w)));
    expect(notes.join(" ")).not.toContain("lebih dari");
  });

  it.each([
    { name: "voucher ends before today's sending ends", backlog: 0, endsAt: new Date(Date.UTC(2026, 9, 21, 5)), voucher: true, want: "VOUCHER" },
    { name: "backlog fills the voucher's life", backlog: 500, endsAt: new Date(Date.UTC(2026, 9, 23, 5)), voucher: true, want: "VOUCHER" },
    { name: "backlog fills a no-voucher promo's 7 days", backlog: 5000, endsAt: noVoucherEnds, voucher: false, want: "NO_VOUCHER" },
    { name: "one guest still fits (reverse case)", backlog: 59, endsAt: new Date(Date.UTC(2026, 9, 23, 5)), voucher: true, want: null },
  ])("turns Kirim off when nobody is reached before the promo ends: $name (QA on #604)", async ({ backlog, endsAt, voucher, want }) => {
    const m = await import("@/app/admin/(app)/m/[merchant]/crm/_lib/promo-send-block");
    const state = { recipients: 10, backlog, capacity: long, promoEndsAt: endsAt, voucher };
    const sentence = want === "VOUCHER" ? m.NONE_BEFORE_END_VOUCHER : want === "NO_VOUCHER" ? m.NONE_BEFORE_END_NO_VOUCHER : null;
    expect(m.promoNoneBeforeEnd(state)).toBe(sentence);
    const block = { whatsAppReady: true, styleReady: true, audience: 10, scheduled: false, freeDishMissing: false, noneBeforeEnd: m.promoNoneBeforeEnd(state) };
    expect(m.promoSendBlock(block)).toBe(sentence);
    // A scheduled send is counted at its own time, so it is not blocked by today's queue.
    expect(m.promoSendBlock({ ...block, scheduled: true })).toBeNull();
  });

  it("keeps the warnings in the words PM approved, and looks as far ahead as the longest voucher", async () => {
    const { SPREAD_VOUCHER_WARNING, SPREAD_NO_VOUCHER_WARNING } = await import("@/app/admin/(app)/m/[merchant]/crm/_lib/promo-send-block");
    expect(SPREAD_VOUCHER_WARNING).toBe("Sebagian tamu tidak akan menerima promo karena voucher habis sebelum giliran mereka. Perpanjang masa berlaku atau kecilkan kelompok.");
    const { NONE_BEFORE_END_VOUCHER } = await import("@/app/admin/(app)/m/[merchant]/crm/_lib/promo-send-block");
    expect(NONE_BEFORE_END_VOUCHER).toBe("Tidak ada tamu yang bisa dikirimi sebelum promo berakhir. Perpanjang masa berlaku atau kecilkan kelompok.");
    const { NONE_BEFORE_END_NO_VOUCHER } = await import("@/app/admin/(app)/m/[merchant]/crm/_lib/promo-send-block");
    expect(NONE_BEFORE_END_NO_VOUCHER).toBe("Belum bisa dikirim: jatah WhatsApp 7 hari ke depan sudah terpakai promo lain. Coba lagi besok.");
    expect(SPREAD_NO_VOUCHER_WARNING).toBe("Sebagian tamu tidak akan menerima promo karena promo tanpa voucher berhenti dikirim setelah 7 hari. Kecilkan kelompok.");
    expect(readFileSync("src/app/admin/(app)/m/[merchant]/crm/_lib/promo.ts", "utf8")).toContain("promoCapacity(crm, guard.config, guard.senderKey, now, PROMO_MAX_VALID_DAYS + 1)");
  });

  it("shows the notes for a send now, without blocking Kirim", () => {
    const ui = readFileSync("src/app/admin/(app)/m/[merchant]/crm/_ui/QuickPromo.tsx", "utf8");
    expect(ui).toContain("const spreadNotes = spread && !sendAt ? promoSpreadNotes(spread) : [];");
    expect(ui).toContain("noneBeforeEnd: spread ? promoNoneBeforeEnd(spread) : null,");
    expect(ui).toContain("promoEndsAt: program ? expires : new Date(screen.noVoucherEndsAt)");
    const block = readFileSync("src/app/admin/(app)/m/[merchant]/crm/_lib/promo-send-block.ts", "utf8");
    expect(block.slice(block.indexOf("export function promoSendBlock"), block.indexOf("const count"))).not.toContain("bertahap");
  });
});

describe("Kirim lagi and the result card after the #593 audit (#601)", () => {
  it("says why an address that is not a promo id opens a new promo (QA R4)", async () => {
    const { promoAgainGiven, promoAgainId } = await import("@/app/admin/(app)/m/[merchant]/crm/_lib/promo-links");
    const { SEND_AGAIN_REFUSALS } = await import("@/lib/crm/promo-copy");
    expect(promoAgainGiven({ lagi: "bukan-id" })).toBe(true);
    expect(promoAgainId({ lagi: "bukan-id" })).toBeNull();
    expect(promoAgainGiven({})).toBe(false);
    const loader = readFileSync("src/app/admin/(app)/m/[merchant]/crm/_lib/promo.ts", "utf8");
    expect(loader).toContain("againGiven && !found ? SEND_AGAIN_REFUSALS.missing : null");
    expect(readFileSync("src/app/admin/(app)/m/[merchant]/crm/messages/promo/page.tsx", "utf8")).toContain("loadPromoScreen(access, storeScope, new Date(), againId, promoAgainGiven(query))");
    for (const sentence of Object.values(SEND_AGAIN_REFUSALS)) expect(sentence).toMatch(/ini promo baru\.$/);
  });

  it("says how many guests still wait for the first message under a send again's group (QA on #604)", async () => {
    const { sendAgainNote } = await import("@/app/admin/(app)/m/[merchant]/crm/_lib/promo-send-block");
    expect(sendAgainNote(0)).toBe("penerima promo ini, tanpa yang sudah datang lagi, masih memegang vouchernya, atau masih menunggu pesannya");
    expect(sendAgainNote(1200)).toBe(
      "penerima promo ini, tanpa yang sudah datang lagi, masih memegang vouchernya, atau masih menunggu pesannya. 1.200 tamu masih menunggu pesan promo ini karena batas harian WhatsApp, jadi belum dihitung",
    );
    expect(readFileSync("src/app/admin/(app)/m/[merchant]/crm/_lib/promo.ts", "utf8")).toContain("note: sendAgainNote(await chainWaitingCount(crm, merchantId, source.campaignId))");
  });

  it("says a cancelled promo apart from one still sending (QA on #604)", async () => {
    const { SEND_AGAIN_REFUSALS } = await import("@/lib/crm/promo-copy");
    expect(SEND_AGAIN_REFUSALS.cancelled).toBe("Promo ini dibatalkan, jadi tidak bisa dikirim lagi ke kelompok yang sama; ini promo baru.");
    expect(SEND_AGAIN_REFUSALS.cancelled).not.toContain("belum selesai");
  });

  it("uses the send-again words when nobody is left to send again to", async () => {
    const { promoSendBlock } = await import("@/app/admin/(app)/m/[merchant]/crm/_lib/promo-send-block");
    const { NO_AUDIENCE, NO_AUDIENCE_AGAIN } = await import("@/lib/crm/promo-copy");
    const state = { whatsAppReady: true, styleReady: true, audience: 0, scheduled: false, freeDishMissing: false };
    expect(promoSendBlock({ ...state, again: true })).toBe(NO_AUDIENCE_AGAIN);
    expect(promoSendBlock(state)).toBe(NO_AUDIENCE);
  });

  it("shows Kirim lagi on an email promo too, since Kirim promo sends by email as well (#605)", () => {
    expect(readFileSync("src/app/admin/(app)/m/[merchant]/crm/messages/page.tsx", "utf8")).toContain('{canSend && campaign.status === "sent" && <SendAgain');
    expect(readFileSync("src/app/admin/(app)/m/[merchant]/crm/page.tsx", "utf8")).not.toContain('lastPromo.channel === "whatsapp" && <SendAgain');
  });

  it("states the result as two rates, not \"50.0 poin persentase\" (QA R5)", async () => {
    const { liftSentence } = await import("@/app/admin/(app)/m/[merchant]/crm/_ui/format");
    const report = { liftPoints: 50, treated: { conversionRate: 0.625 }, holdout: { conversionRate: 0.125 } };
    const sentence = liftSentence(report);
    expect(sentence).toBe("Yang dikirimi promo lebih banyak datang lagi: 62,5% dibanding 12,5% yang tidak dikirimi.");
    expect(sentence).not.toMatch(/poin persentase|\d\.\d/);
    expect(liftSentence({ ...report, liftPoints: 0 })).toBe("Belum terlihat tambahan dibanding yang tidak dikirimi.");
    expect(liftSentence({ ...report, liftPoints: null })).toBe("Selisih dengan yang tidak dikirimi muncul setelah kedua kelompok punya anggota.");
  });
});
