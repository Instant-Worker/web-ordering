import { EMAIL_UNCONFIRMED_SKIP, HOLDOUT_MIN_GROUP, NO_AUDIENCE, NO_AUDIENCE_AGAIN, PROMO_NO_VOUCHER_DAYS } from "@/lib/crm/promo-copy";
import { lifeDays, promoNoneBeforeEnd, promoSendDays, type SpreadState } from "@/lib/crm/promo-spread";

export { NONE_BEFORE_END_NO_VOUCHER, NONE_BEFORE_END_VOUCHER, promoNoneBeforeEnd, promoSendDays } from "@/lib/crm/promo-spread";

/**
 * Why "Kirim" on the promo screen is off, or null when it is on. The count on the screen is taken
 * when the page loads, for a send now. With a date picked the server counts at that date instead
 * (`createQuickPromo`), when a weekly cap may have passed, so a 0 here does not block a schedule
 * (review 5588323952); the server still refuses one that reaches nobody.
 */
export function promoSendBlock(state: {
  whatsAppReady: boolean;
  /** Why the picked channel cannot send (`promoChannelOff`), for email (#605); wins over the rest. */
  channelOff?: string | null;
  styleReady: boolean;
  audience: number;
  scheduled: boolean;
  freeDishMissing: boolean;
  /** `promoNoneBeforeEnd` for a send now: nobody would get it before it ends. */
  noneBeforeEnd?: string | null;
  /** A "Kirim lagi": nobody left says why, in the server's own words (#593 audit). */
  again?: boolean;
}): string | null {
  if (state.channelOff) return state.channelOff;
  if (!state.whatsAppReady) return "WhatsApp belum tersambung. Hubungi tim Servana untuk menyambungkannya.";
  if (!state.styleReady) return "Gaya ini belum disetujui WhatsApp. Pilih gaya lain.";
  if (state.audience === 0 && !state.scheduled) return state.again ? NO_AUDIENCE_AGAIN : NO_AUDIENCE;
  if (state.freeDishMissing) return "Pilih item menu yang digratiskan.";
  if (state.noneBeforeEnd && !state.scheduled) return state.noneBeforeEnd;
  return null;
}

const count = (n: number) => new Intl.NumberFormat("id-ID").format(n);

/**
 * The owner's test customers a promo also goes to, apart from the guests' count (ADR-079). With no
 * guest in the group it says so plainly instead of "Tidak ada penerima" over a send that still goes.
 */
export function promoTestNote(tests: number, audience: number): string {
  if (audience === 0) return `Belum ada tamu yang cocok. Salinan uji tetap dikirim ke ${count(tests)} pelanggan uji, hanya ke alamat di daftar uji.`;
  return `Juga dikirim ke ${count(tests)} pelanggan uji, tidak ikut dihitung. Pesannya hanya sampai ke alamat di daftar uji.`;
}

/** The send button for a send now: guests, or the test copies alone when no guest matches (ADR-079). */
export function promoSendNowLabel(audience: number, tests: number): string {
  if (audience === 0 && tests > 0) return `Kirim sekarang ke ${count(tests)} pelanggan uji`;
  return `Kirim sekarang ke ${count(audience)} orang`;
}

/** Who a send goes to, for the toast: guests, or the test copies alone when no guest matches (ADR-079). */
export function promoRecipientsText(audience: number, tests: number): string {
  return audience === 0 && tests > 0 ? `${count(tests)} pelanggan uji` : `${count(audience)} orang`;
}

/**
 * The sentence under "Kirim". For a send now it gives the screen's count. With a date picked that
 * count is today's, not the send's, so it says the count is taken again at the send time instead of
 * promising a number or a cap window it would not keep (review 5588763881).
 */
export function promoAudienceNote(state: { audience: number; heldOut: number; capDays: number; measure: boolean; scheduled: boolean; channel?: "whatsapp" | "email" | "both" }): string {
  // Email counts only an address the guest confirmed (ADR-082); the cap counts promos on either channel.
  const address = state.channel === "both" ? "punya nomor atau email yang sudah dikonfirmasi" : state.channel === "email" ? "punya email yang sudah dikonfirmasi" : "punya nomor";
  if (state.scheduled) {
    const cap = state.capDays > 0 ? `, dan belum dapat promo ${state.capDays} hari sebelum waktu kirim` : "";
    const held = state.measure ? " Sebagian sengaja tidak dikirimi untuk mengukur hasil." : "";
    return `Penerima dihitung saat promo dikirim: yang setuju terima promo, ${address}${cap}.${held}`;
  }
  // Nobody left: no count and no comparison group to explain (#622: "4 orang lagi sengaja tidak dikirimi" under a Kirim lagi of 0).
  if (state.audience === 0) return "Tidak ada penerima.";
  const cap = state.capDays > 0 ? `, belum dapat promo ${state.capDays} hari terakhir` : "";
  const held =
    state.measure && state.heldOut > 0
      ? ` ${count(state.heldOut)} orang lagi sengaja tidak dikirimi untuk mengukur hasil.`
      : // Under 20 people there is no comparison group (#587 item 5): say so rather than promise a measure.
        state.measure && state.audience > 0 && state.audience < HOLDOUT_MIN_GROUP
        ? ` Di bawah ${HOLDOUT_MIN_GROUP} orang, semua dikirimi dan hasilnya tidak diukur.`
        : "";
  return `${count(state.audience)} orang sudah disaring: setuju terima promo, ${address}${cap}.${held}`;
}

/**
 * The note under a send again's fixed group (QA on #604): who it leaves out, and how many still wait
 * for the first message behind the daily limit, so "· 0" while they wait is explained.
 */
export function sendAgainNote(waiting: number): string {
  const base = "penerima promo ini, tanpa yang sudah datang lagi, masih memegang vouchernya, atau masih menunggu pesannya";
  return waiting > 0 ? `${base}. ${count(waiting)} tamu masih menunggu pesan promo ini karena batas harian WhatsApp, jadi belum dihitung` : base;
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

/** When email promos go out (ADR-082): the WhatsApp promo hours, with no daily limit. */
export function promoEmailWindowNote(hours: { from: string; to: string }): string {
  return `Promo email keluar pukul ${hours.from}–${hours.to} waktu cabang pelanggan, dengan tautan berhenti langganan di setiap email.`;
}

/** The way out of a WhatsApp promo the daily limit cannot carry (#605): the same promo by email. */
export const EMAIL_INSTEAD = "Atau kirim lewat email.";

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
 * record it, who can (review of #559). Email promo consent comes only from the guest's own confirmation
 * in Poin saya (ADR-080), so its sentence names no Studio button (#605 passes "email").
 */
export function promoConsentNote(noConsent: number, canRecord = true, channel: "whatsapp" | "email" = "whatsapp"): string | null {
  if (noConsent <= 0) return null;
  if (channel === "email") {
    return `${count(noConsent)} pelanggan belum setuju terima promo lewat email, jadi tidak dihitung. Persetujuan ini hanya dari pelanggan sendiri: isi email di Poin saya, centang kotak promo, lalu buka tautan konfirmasinya.`;
  }
  const left = `${count(noConsent)} pelanggan belum setuju terima promo, jadi tidak dihitung.`;
  return canRecord
    ? `${left} Catat persetujuannya di detail pelanggan, lewat tombol “Catat mau terima promo”.`
    : `${left} Minta staf yang boleh mengubah data pelanggan mencatat persetujuannya.`;
}

/**
 * Guests of the group an email promo leaves out because their address is not confirmed, or null when
 * nobody is (PM CRM on #673). Studio sends them nothing to ask for it: the guest confirms in Poin saya.
 */
export function promoUnconfirmedNote(unconfirmed: number): string | null {
  if (unconfirmed <= 0) return null;
  return `${count(unconfirmed)} pelanggan ${EMAIL_UNCONFIRMED_SKIP}. Pelanggan mengonfirmasinya sendiri di Poin saya.`;
}

/**
 * What "WhatsApp dan email" reaches, channel by channel (#540, ADR-088): "WhatsApp 180, email 95". A guest
 * who agreed to both is in both numbers and gets two messages with one voucher; a guest who agreed to one
 * is in that one only; a guest who agreed to neither is left out.
 */
export function promoBothNote(both: { whatsapp: number; email: number }): string {
  return `Lewat WhatsApp ${count(both.whatsapp)} orang, lewat email ${count(both.email)} orang. Yang setuju kedua kanal dapat dua pesan dengan kode voucher yang sama.`;
}

/** What "WhatsApp dan email" means for a guest, on the suggestion sheet (#737): consent is judged per channel. */
export const BOTH_CHANNELS_NOTE = "Pelanggan yang punya kedua izin dapat pesan di kedua kanal (kode voucher sama).";
