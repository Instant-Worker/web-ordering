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

  it("reads a free item as \"gratis Kopi Susu\" in {{hadiah}}", () => {
    const expiresAt = new Date("2026-11-02T10:00:00Z");
    const free = { name: "Gratis Kopi Susu", discountType: "free_dish", value: 0, maxDiscount: null, minSpend: 30_000 };
    expect(rewardSentence(free, { code: "K7PQ", expiresAt })).toMatch(/^Gunakan kode K7PQ untuk gratis Kopi Susu dengan belanja minimal Rp30\.000, berlaku sampai 2 November 2026$/);
    expect(rewardSentence({ ...free, name: "Kopi Susu" }, { code: "K7PQ", expiresAt })).toMatch(/untuk hadiah Kopi Susu/);
  });
});

describe("Kirim lagi toast (QA smoke of #511)", () => {
  it("says how many people the send reaches, like the first send's toast", () => {
    const source = readFileSync("src/app/admin/(app)/m/[merchant]/crm/_ui/SendAgain.tsx", "utf8");
    expect(source).toMatch(/toast\.sending\(result\.campaignId, result\.audience\)/);
    expect(source).not.toMatch(/toast\.sending\([^)]*, null\)/);
  });
});
