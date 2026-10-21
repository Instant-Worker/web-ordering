import { HOLDOUT_MIN_GROUP, NO_AUDIENCE, NO_AUDIENCE_AGAIN, PROMO_NO_VOUCHER_DAYS } from "@/lib/crm/promo-copy";

/**
 * Why "Kirim" on the promo screen is off, or null when it is on. The count on the screen is taken
 * when the page loads, for a send now. With a date picked the server counts at that date instead
 * (`createQuickPromo`), when a weekly cap may have passed, so a 0 here does not block a schedule
 * (review 5588323952); the server still refuses one that reaches nobody.
 */
export function promoSendBlock(state: {
  whatsAppReady: boolean;
  styleReady: boolean;
  audience: number;
  scheduled: boolean;
  freeDishMissing: boolean;
  /** `promoNoneBeforeEnd` for a send now: nobody would get it before it ends. */
  noneBeforeEnd?: string | null;
  /** A "Kirim lagi": nobody left says why, in the server's own words (#593 audit). */
  again?: boolean;
}): string | null {
  if (!state.whatsAppReady) return "WhatsApp belum tersambung. Hubungi tim Servana untuk menyambungkannya.";
  if (!state.styleReady) return "Gaya ini belum disetujui WhatsApp. Pilih gaya lain.";
  if (state.audience === 0 && !state.scheduled) return state.again ? NO_AUDIENCE_AGAIN : NO_AUDIENCE;
  if (state.freeDishMissing) return "Pilih item menu yang digratiskan.";
  if (state.noneBeforeEnd && !state.scheduled) return state.noneBeforeEnd;
  return null;
}

const count = (n: number) => new Intl.NumberFormat("id-ID").format(n);

/**
 * The sentence under "Kirim". For a send now it gives the screen's count. With a date picked that
 * count is today's, not the send's, so it says the count is taken again at the send time instead of
 * promising a number or a cap window it would not keep (review 5588763881).
 */
export function promoAudienceNote(state: { audience: number; heldOut: number; capDays: number; measure: boolean; scheduled: boolean }): string {
  if (state.scheduled) {
    const cap = state.capDays > 0 ? `, dan belum dapat promo ${state.capDays} hari sebelum waktu kirim` : "";
    const held = state.measure ? " Sebagian sengaja tidak dikirimi untuk mengukur hasil." : "";
    return `Penerima dihitung saat promo dikirim: yang setuju terima promo, punya nomor${cap}.${held}`;
  }
  const cap = state.capDays > 0 ? `, belum dapat promo ${state.capDays} hari terakhir` : "";
  const held =
    state.measure && state.heldOut > 0
      ? ` ${count(state.heldOut)} orang lagi sengaja tidak dikirimi untuk mengukur hasil.`
      : // Under 20 people there is no comparison group (#587 item 5): say so rather than promise a measure.
        state.measure && state.audience > 0 && state.audience < HOLDOUT_MIN_GROUP
        ? ` Di bawah ${HOLDOUT_MIN_GROUP} orang, semua dikirimi dan hasilnya tidak diukur.`
        : "";
  return `${count(state.audience)} orang sudah disaring: setuju terima promo, punya nomor${cap}.${held}`;
}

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

/**
 * The note under a send again's fixed group (QA on #604): who it leaves out, and how many still wait
 * for the first message behind the daily limit, so "· 0" while they wait is explained.
 */
export function sendAgainNote(waiting: number): string {
  const base = "penerima promo ini, tanpa yang sudah datang lagi, masih memegang vouchernya, atau masih menunggu pesannya";
  return waiting > 0 ? `${base}. ${count(waiting)} tamu masih menunggu pesan promo ini karena batas harian WhatsApp, jadi belum dihitung` : base;
}

/** Nobody can be reached before the promo ends: Kirim is off (QA on #604). */
export const NONE_BEFORE_END_VOUCHER = "Tidak ada tamu yang bisa dikirimi sebelum promo berakhir. Perpanjang masa berlaku atau kecilkan kelompok.";
// PM CRM's wording for a promo without a voucher, whose life is fixed at 7 days (b11eb09b).
export const NONE_BEFORE_END_NO_VOUCHER = `Belum bisa dikirim: jatah WhatsApp ${PROMO_NO_VOUCHER_DAYS} hari ke depan sudah terpakai promo lain. Coba lagi besok.`;

type SpreadState = { recipients: number; backlog: number; capacity: readonly { slots: number; endsAt: string }[]; promoEndsAt: Date; voucher: boolean };

/** The send days the promo has: those whose send hours end before it does. */
const lifeDays = (state: SpreadState) => state.capacity.filter((day) => new Date(day.endsAt) <= state.promoEndsAt);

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

/** What the screen says when part of a promo would outlive itself (#593 review 5600790556). */
export const SPREAD_VOUCHER_WARNING = "Sebagian tamu tidak akan menerima promo karena voucher habis sebelum giliran mereka. Perpanjang masa berlaku atau kecilkan kelompok.";
export const SPREAD_NO_VOUCHER_WARNING = `Sebagian tamu tidak akan menerima promo karena promo tanpa voucher berhenti dikirim setelah ${PROMO_NO_VOUCHER_DAYS} hari. Kecilkan kelompok.`;

/**
 * "Dikirim bertahap selama N hari" when the send does not fit today's remaining WhatsApp quota, and a
 * warning when part of it would go out after the promo itself ends (#593, PM CRM). A promo lives until
 * its voucher expires, or `PROMO_NO_VOUCHER_DAYS` after it is queued without one; main drops what is
 * still queued then, so those guests get nothing. The days counted never go past that end, so the
 * note never promises more days than the promo has (review 5600790556). A day counts only when its
 * send hours end before the promo does. Never blocks the send. Empty for a send that fits one day.
 */
export function promoSpreadNotes(state: SpreadState): string[] {
  // Nobody reached at all is not "sebagian": Kirim is off with its own sentence (`promoNoneBeforeEnd`).
  if (state.recipients <= 0 || promoNoneBeforeEnd(state)) return [];
  const life = lifeDays(state);
  const notes: string[] = [];
  const spread = promoSendDays(state.recipients, state.backlog, life);
  if (spread) {
    // A send that fits one day is not spread, today or later (#593 review): no "selama 1 hari".
    if (spread.days > 1) notes.push(`Dikirim bertahap selama ${spread.days} hari karena batas harian WhatsApp.`);
    return notes;
  }
  // It does not all fit before the promo ends: it sends every day it can, then stops.
  const sending = promoSendDays(1, state.backlog, life);
  const days = sending ? life.length - sending.first : 0;
  if (days > 1) notes.push(`Dikirim bertahap selama ${days} hari karena batas harian WhatsApp.`);
  notes.push(state.voucher ? SPREAD_VOUCHER_WARNING : SPREAD_NO_VOUCHER_WARNING);
  return notes;
}

/**
 * When promos go out, said before the owner sends (QA uji-574-576-581, 576-1): the number's send hours
 * and today's limit, and that a promo not sent within 24 hours is not sent (#587 item 6).
 */
export function promoSendWindowNote(window: { from: string; to: string; limitToday: number }): string {
  return `Promo keluar pukul ${window.from}–${window.to}, paling banyak ${count(window.limitToday)} pesan promo per hari dari nomor WhatsApp ini. Promo berhenti dikirim kalau WhatsApp terputus lebih dari 24 jam.`;
}

/**
 * A group chip's text. For a send now it carries the screen's count (with the held-out guests when
 * results are not measured, since they are sent to as well). With a date picked that count is
 * today's, so the chip shows the label only (review 5588933791).
 */
export function promoChipLabel(group: { label: string; audience: number; heldOut: number }, state: { measure: boolean; scheduled: boolean }): string {
  if (state.scheduled) return group.label;
  return `${group.label} · ${count(state.measure ? group.audience : group.audience + group.heldOut)}`;
}

/**
 * Who the count leaves out because they never agreed to receive promos (#544 point 10), or null when
 * nobody is. Consent is recorded per customer, so the sentence says where, or, for staff who may not
 * record it, who can (review of #559).
 */
export function promoConsentNote(noConsent: number, canRecord = true): string | null {
  if (noConsent <= 0) return null;
  const left = `${count(noConsent)} pelanggan belum setuju terima promo, jadi tidak dihitung.`;
  return canRecord
    ? `${left} Catat persetujuannya di detail pelanggan, lewat tombol “Catat mau terima promo”.`
    : `${left} Minta staf yang boleh mengubah data pelanggan mencatat persetujuannya.`;
}
