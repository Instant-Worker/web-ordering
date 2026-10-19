import type { SegmentRules } from "./segments";
import type { PromoKind } from "./styles";
import { localDate } from "./time";

/**
 * "Kepada siapa" on the one-screen promo (#400 unit 5): four groups, each sending the message
 * styles of the same promo kind (styles.ts). Rules are built for the day, so "Ulang tahun bulan
 * ini" is this Jakarta month.
 */
export interface PromoGroup {
  key: PromoKind;
  label: string;
  /** What the chip means, under it. */
  note: string;
  rules: (now: Date) => SegmentRules;
}

export const PROMO_GROUPS: readonly PromoGroup[] = [
  { key: "lapsed", label: "Lama tidak datang", note: "belum datang 30 hari, pernah datang dalam 6 bulan", rules: () => ({ minOrders: 1, inactiveForDays: 30, orderedWithinDays: 180 }) },
  { key: "loyal", label: "Pelanggan setia", note: "3 kali datang atau lebih, terakhir dalam 60 hari", rules: () => ({ minOrders: 3, orderedWithinDays: 60 }) },
  { key: "birthday", label: "Ulang tahun bulan ini", note: "yang mengisi tanggal lahir", rules: (now) => ({ birthdayMonth: localDate(now).month }) },
  { key: "everyone", label: "Semua", note: "semua pelanggan terdaftar", rules: () => ({}) },
];

export function findPromoGroup(key: string): PromoGroup | null {
  return PROMO_GROUPS.find((g) => g.key === key) ?? null;
}
