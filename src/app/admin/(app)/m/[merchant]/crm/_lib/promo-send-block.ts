import { HOLDOUT_MIN_GROUP, NO_AUDIENCE } from "@/lib/crm/promo-copy";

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
}): string | null {
  if (!state.whatsAppReady) return "WhatsApp belum tersambung. Hubungi tim Servana untuk menyambungkannya.";
  if (!state.styleReady) return "Gaya ini belum disetujui WhatsApp. Pilih gaya lain.";
  if (state.audience === 0 && !state.scheduled) return NO_AUDIENCE;
  if (state.freeDishMissing) return "Pilih item menu yang digratiskan.";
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
 * "Dikirim bertahap selama N hari" when the send does not fit today's remaining WhatsApp quota, and
 * the voucher warning when it expires before the last day's sending ends (#593, PM CRM). Main drops a
 * promo whose voucher has expired, so those guests get nothing, not a late promo: the wording says so.
 * Never blocks the send. Empty for a send that fits today.
 */
export function promoSpreadNotes(
  state: { recipients: number; backlog: number; capacity: readonly { slots: number; endsAt: string }[]; voucherExpiresAt: Date | null },
): string[] {
  if (state.recipients <= 0) return [];
  const spread = promoSendDays(state.recipients, state.backlog, state.capacity);
  const horizon = state.capacity.length;
  const notes: string[] = [];
  // A send that fits one day is not spread, today or later (#593 review): no "selama 1 hari".
  if (!spread) notes.push(`Dikirim bertahap selama lebih dari ${horizon} hari karena batas harian WhatsApp.`);
  else if (spread.days > 1) notes.push(`Dikirim bertahap selama ${spread.days} hari karena batas harian WhatsApp.`);
  const lastEnds = spread ? new Date(state.capacity[spread.last].endsAt) : null;
  if (state.voucherExpiresAt && (!lastEnds || state.voucherExpiresAt < lastEnds)) {
    notes.push("Sebagian tamu tidak akan menerima promo karena voucher habis sebelum giliran mereka. Perpanjang masa berlaku atau kecilkan kelompok.");
  }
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
