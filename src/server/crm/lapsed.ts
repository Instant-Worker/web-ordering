import type { SegmentRules } from "./segments";

/**
 * "Lama tidak datang", one rule wherever it is named (PM CRM on #511): ordered before, not in the
 * last 30 days, and last came within 180 days. The customer list chip, its download and the promo
 * group all read it, so the same words always mean the same people. No runtime imports: the promo
 * screen's client code reads the group list too.
 */
export const LAPSED_DAYS = 30;
export const LAPSED_WITHIN_DAYS = 180;
export const LAPSED_RULES: SegmentRules = { minOrders: 1, inactiveForDays: LAPSED_DAYS, orderedWithinDays: LAPSED_WITHIN_DAYS };

/** How the rule reads under its chip, on the promo screen and on Daftar pelanggan (review 5588323952). */
export const LAPSED_NOTE = "belum datang 30 hari, pernah datang dalam 6 bulan";
