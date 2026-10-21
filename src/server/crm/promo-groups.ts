import { LAPSED_NOTE, LAPSED_RULES } from "./lapsed";
import type { SegmentRules } from "./segments";
import type { PromoKind } from "./styles";

/**
 * "Kepada siapa" on the one-screen promo (#400 unit 5): four groups, each sending the message
 * styles of the same promo kind (styles.ts). No rule names a date: each is resolved at the clock it
 * is read at, so "Ulang tahun bulan ini" is the Jakarta month the promo is counted and sent in.
 */
export interface PromoGroup {
  key: PromoKind;
  label: string;
  /** What the chip means, under it. */
  note: string;
  rules: (now: Date) => SegmentRules;
}

export const PROMO_GROUPS: readonly PromoGroup[] = [
  { key: "lapsed", label: "Lama tidak datang", note: LAPSED_NOTE, rules: () => ({ ...LAPSED_RULES }) },
  { key: "loyal", label: "Pelanggan setia", note: "3 kali datang atau lebih, terakhir dalam 60 hari", rules: () => ({ minOrders: 3, orderedWithinDays: 60 }) },
  { key: "birthday", label: "Ulang tahun bulan ini", note: "yang mengisi tanggal lahir", rules: () => ({ birthdayThisMonth: true }) },
  { key: "everyone", label: "Semua", note: "semua pelanggan terdaftar", rules: () => ({}) },
];

export function findPromoGroup(key: string): PromoGroup | null {
  return PROMO_GROUPS.find((g) => g.key === key) ?? null;
}

/** Rules compared as values: keys in any order, undefined left out. */
function canonical(rules: unknown): string {
  return JSON.stringify(rules, (_key, value) =>
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== undefined).sort(([a], [b]) => a.localeCompare(b)))
      : value,
  );
}

/**
 * The chip a promo was sent to, from its group's stored rules, not its name (#593 review): "Kirim
 * lagi" opens the screen on it. Null when the rules match no chip.
 */
export function promoGroupForRules(rules: SegmentRules, now: Date): PromoGroup | null {
  const wanted = canonical(rules);
  return PROMO_GROUPS.find((g) => canonical(g.rules(now)) === wanted) ?? null;
}
