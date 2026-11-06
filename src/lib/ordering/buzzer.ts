/**
 * Nomor buzzer (ORD2-13a, ADR-098): the number on the pager a guest takes at the counter. Pure rules shared by
 * the checkout field, the status page and the server, so a number is judged the same way everywhere.
 */

export type BuzzerMode = "off" | "optional" | "required";

/** The hard limit of the database (4 digits); the store's range sits inside it. */
export const BUZZER_HARD_MAX = 9999;
export const BUZZER_DEFAULT_MAX = 99;

export const BUZZER_REQUIRED_MESSAGE = "Masukkan nomor yang tertera di buzzer.";
export const BUZZER_TAKEN_MESSAGE = "Nomor ini sedang dipakai. Cek lagi nomor di buzzer Anda.";
export const buzzerRangeMessage = (max: number) => `Nomor harus antara 1 dan ${max}.`;

/** Orders that hold their number: from the moment they are saved until they are completed, cancelled, expired or refunded. */
export const BUZZER_HOLDING_STATUSES = ["pending_payment", "placed", "sent_to_pos", "pos_failed", "preparing", "ready"] as const;
/** A guest may change the number until the order is ready (R-BZ-05). */
export const GUEST_BUZZER_EDIT_STATUSES = ["pending_payment", "placed", "sent_to_pos", "pos_failed", "preparing"] as const;
/** How many times a guest may change the number of one order (PM, part E); staff have no limit. */
export const GUEST_BUZZER_CHANGES_MAX = 3;
/** Studio warns about an order that has held its number this long; staff then release it by hand (PM, part E). */
export const BUZZER_STALE_HOURS = 12;

export type BuzzerCheck = { ok: true; value: number | null } | { ok: false; message: string };

/**
 * Reads what was typed. Spaces are trimmed, digits only, leading zeros dropped ("05" is 5), "0" and "00" refused,
 * above the store's range refused. Blank is `null` when optional, a refusal when required.
 */
export function checkBuzzer(raw: unknown, mode: Exclude<BuzzerMode, "off">, max: number): BuzzerCheck {
  const text = typeof raw === "number" ? String(raw) : typeof raw === "string" ? raw.trim() : "";
  if (text === "") return mode === "required" ? { ok: false, message: BUZZER_REQUIRED_MESSAGE } : { ok: true, value: null };
  if (!/^\d{1,8}$/.test(text)) return { ok: false, message: buzzerRangeMessage(max) };
  const value = Number(text);
  if (value < 1 || value > Math.min(max, BUZZER_HARD_MAX)) return { ok: false, message: buzzerRangeMessage(max) };
  return { ok: true, value };
}

/** Whether an order has held its number longer than Studio tolerates before it warns (PM, part E). */
const buzzerHeldTooLong = (placedAt: Date, now: Date = new Date()) => now.getTime() - placedAt.getTime() > BUZZER_STALE_HOURS * 3_600_000;

/** Studio's warning, on the order list and the order page: the order still holds a number and has for too long. */
export const buzzerStale = (order: { buzzerNumber: number | null; status: string; placedAt: Date }, now: Date = new Date()) =>
  order.buzzerNumber !== null && (BUZZER_HOLDING_STATUSES as readonly string[]).includes(order.status) && buzzerHeldTooLong(order.placedAt, now);
