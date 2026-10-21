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
 * When promos go out, said before the owner sends (QA uji-574-576-581, 576-1): the number's send hours
 * and today's limit, and that a promo not sent within 24 hours is not sent (#587 item 6).
 */
export function promoSendWindowNote(window: { from: string; to: string; limitToday: number }): string {
  return `Promo keluar pukul ${window.from}–${window.to}, paling banyak ${count(window.limitToday)} pesan promo per hari dari nomor WhatsApp ini. Pesan yang belum terkirim dalam 24 jam tidak dikirim.`;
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
