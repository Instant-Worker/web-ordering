import { PROMO_NO_VOUCHER_DAYS } from "./promo-copy";

/*
 * When a promo's WhatsApp messages go out, given each day's promo capacity (ADR-071), and whether
 * anyone gets it before it ends. Pure and client-safe: the promo screen shows it and `createQuickPromo`
 * refuses with the same sentence (QA on #604: the screen alone could be bypassed).
 */

/**
 * The days a send of `recipients` spreads over, behind `backlog` promos already waiting, given each
 * day's capacity from today (`promoCapacity`). `first` and `last` are day indexes from today; null
 * when it does not fit the horizon. Today counts only when it still has slots.
 */
export function promoSendDays(recipients: number, backlog: number, capacity: readonly { slots: number }[]): { first: number; last: number; days: number } | null {
  if (recipients <= 0) return null;
  let ahead = Math.max(0, backlog);
  let left = recipients;
  let first = -1;
  for (let k = 0; k < capacity.length; k++) {
    let slots = capacity[k].slots;
    const used = Math.min(ahead, slots);
    ahead -= used;
    slots -= used;
    if (slots <= 0) continue;
    if (first < 0) first = k;
    left -= slots;
    if (left <= 0) return { first, last: k, days: k - first + 1 };
  }
  return null;
}

/** Nobody can be reached before the promo ends: Kirim is off (QA on #604). */
export const NONE_BEFORE_END_VOUCHER = "Tidak ada tamu yang bisa dikirimi sebelum promo berakhir. Perpanjang masa berlaku atau kecilkan kelompok.";
// PM CRM's wording for a promo without a voucher, whose life is fixed at 7 days (b11eb09b).
export const NONE_BEFORE_END_NO_VOUCHER = `Belum bisa dikirim: jatah WhatsApp ${PROMO_NO_VOUCHER_DAYS} hari ke depan sudah terpakai promo lain. Coba lagi besok.`;

export type SpreadState = { recipients: number; backlog: number; capacity: readonly { slots: number; endsAt: string }[]; promoEndsAt: Date; voucher: boolean };

/** The send days the promo has: those whose send hours end before it does. */
export const lifeDays = (state: SpreadState) => state.capacity.filter((day) => new Date(day.endsAt) <= state.promoEndsAt);

/**
 * Why Kirim is off because not one guest would get the promo before it ends (QA on #604): the
 * WhatsApp queue fills its whole life, or its voucher ends before today's sending does. Null when at
 * least one guest is reached; the spread note then says how many days and that some are not.
 */
export function promoNoneBeforeEnd(state: SpreadState): string | null {
  if (state.recipients <= 0) return null;
  if (promoSendDays(1, state.backlog, lifeDays(state))) return null;
  return state.voucher ? NONE_BEFORE_END_VOUCHER : NONE_BEFORE_END_NO_VOUCHER;
}

